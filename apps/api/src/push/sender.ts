// Отправка Web Push: очередь в памяти с ограничением, одна отправка за раз, свой цикл — пивоварня и интерфейс не
// ждут push-сервисов (service/app/push/pusher.py). Ключ сервера — VAPID_PRIVATE_KEY (новый: команда vapid); без него
// уведомления выключены. Подписка, которую отозвал браузер (404 / 410), удаляется. Очередь теряется при падении
// процесса — как и раньше, допустимо (план, раздел 5).
import { createECDH } from 'node:crypto'
import { generateVAPIDKeys, sendNotification } from 'web-push'
import type { Config } from '../config'
import { ConfigError } from '../config'
import type { Db } from '../db'
import { allowedEndpoint } from './endpoint'
import * as q from './queries'
import { describeError } from './safe'

/** Что показывает браузер: urgent висит, пока не нажмут, и звучит заново; action — кнопка (POST на сервис по path). */
export interface PushNote {
  title: string
  body: string
  /** Новое уведомление с той же меткой заменяет прежнее. */
  tag: string
  /** Куда вести по нажатию. */
  url?: string
  urgent?: boolean
  action?: { title: string; path: string }
}

/** Отправитель в Deps (pusher); в тестах — подмена со списком «что отправлено» (test/helpers.ts). */
export interface Pusher {
  /** false — нет ключа VAPID: уведомления выключены, notify ничего не делает. */
  readonly enabled: boolean
  /** Открытый ключ для браузера (applicationServerKey); null без ключа. */
  readonly publicKey: string | null
  /** Поставить уведомление в очередь всем устройствам пользователя. Не блокирует и не бросает; false — не принято
   *  (очередь полна, отправитель остановлен или выключен). */
  notify: (userId: string, note: PushNote) => boolean
  /** Дослать очередь (не дольше drainMs) и остановиться: после этого отправка прекращается и база не трогается. */
  close: () => Promise<void>
}

export interface PushLog {
  info: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
}

/** Как сообщение уходит в push-сервис; по умолчанию — web-push, тест подставляет свой. */
export type Transport = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL: number; urgency: 'normal' | 'high'; timeout: number },
) => Promise<unknown>

const QUEUE_MAX = 100
const GONE = [404, 410]

/** Сроки. Остановка (close-with-grace в main.ts) — 10 с на всё, docker stop_grace_period — 15 с; на остановке потоки SSE
 *  рвутся сразу, push допивает очередь не дольше drainMs, остальное (HTTP-сервер, пул базы) — единицы секунд. */
export interface PushTuning {
  /** Одна отправка на одно устройство, мс: дольше не ждём (сокет web-push получает тот же срок). */
  sendTimeoutMs: number
  /** Сколько на остановке ждать, пока досылается очередь, мс; после — отправка прекращается и база не трогается. */
  drainMs: number
}

const DEFAULT_TUNING: PushTuning = { sendTimeoutMs: 5000, drainMs: 4000 }

/** Новый ключ VAPID: 32 байта закрытого ключа P-256 в base64url — строка для .env. */
export const newPrivateKey = () => generateVAPIDKeys().privateKey

/** Открытый ключ из закрытого; неверный ключ — ConfigError. */
function publicKeyOf(privateKey: string) {
  const raw = Buffer.from(privateKey, 'base64url')
  if (raw.length !== 32) throw new ConfigError('VAPID_PRIVATE_KEY: нужны 32 байта в base64url (новый ключ — команда vapid)')
  const curve = createECDH('prime256v1')
  try {
    curve.setPrivateKey(raw)
  } catch {
    throw new ConfigError('VAPID_PRIVATE_KEY: это не закрытый ключ P-256 (новый ключ — команда vapid)')
  }
  return curve.getPublicKey().toString('base64url')
}

const statusOf = (e: unknown) => typeof e === 'object' && e !== null && 'statusCode' in e && typeof e.statusCode === 'number' ? e.statusCode : undefined

/** Дождаться promise не дольше ms; позже — ошибка «срок вышел» (сам запрос заканчивается по таймауту сокета). */
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('срок отправки вышел'), { code: 'SEND_DEADLINE' })), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

export function createPusher(
  db: Db, vapid: Config['vapid'], log: PushLog, transport: Transport = sendNotification, tuning: Partial<PushTuning> = {},
): Pusher {
  if (!vapid.privateKey) {
    log.warn('уведомления выключены: нет VAPID_PRIVATE_KEY (новый ключ — команда vapid)')
    return { enabled: false, publicKey: null, notify: () => false, close: () => Promise.resolve() }
  }
  const { sendTimeoutMs, drainMs } = { ...DEFAULT_TUNING, ...tuning }
  const publicKey = publicKeyOf(vapid.privateKey)
  const vapidDetails = { subject: vapid.subject, publicKey, privateKey: vapid.privateKey }
  const queue: { userId: string; note: PushNote }[] = []
  let running: Promise<void> | undefined
  let closed = false
  /** После срока остановки: ничего не отправлять и не обращаться к базе (пул закрывается). */
  let stopped = false

  /** Операция с подписками: сбой — в журнал только описанием (без адреса, ключей и SQL с параметрами). */
  async function store(operation: string, userId: string, run: () => Promise<unknown>) {
    if (stopped) return
    try {
      await run()
    } catch (e) {
      log.error(`подписки push: ${operation} (пользователь ${userId}): ${describeError(e)}`)
    }
  }

  async function deliver(sub: q.Subscription, payload: string, note: PushNote) {
    if (stopped) return
    if (!allowedEndpoint(sub.endpoint)) {
      // строка из старой базы или чужая: запрос по такому адресу не делаем
      log.warn(`подписка ${sub.id}: адрес не push-сервис браузера — удаляю`)
      await store('удалить негодную', sub.userId, () => q.deleteSubscriptionVersion(db, sub))
      return
    }
    const host = new URL(sub.endpoint).hostname
    try {
      await withDeadline(transport({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
        vapidDetails, TTL: note.urgent ? 600 : 3600, urgency: note.urgent ? 'high' : 'normal', timeout: sendTimeoutMs,
      }), sendTimeoutMs)
    } catch (e) {
      if (stopped) return
      const status = statusOf(e)
      if (status !== undefined && GONE.includes(status)) {
        log.info(`подписка ${host} отозвана (${status}) — удаляю`)
        await store('удалить отозванную', sub.userId, () => q.deleteSubscriptionVersion(db, sub))
      } else {
        log.warn(`уведомление на ${host} не доставлено: ${describeError(e)}`)
      }
      return
    }
    await store('отметить доставку', sub.userId, () => q.touchSubscription(db, sub))
  }

  /** Все устройства человека — разом: недоступное не задерживает остальные дольше sendTimeoutMs. */
  async function send(userId: string, note: PushNote) {
    const payload = JSON.stringify(note)
    let subs: q.Subscription[] = []
    await store('прочитать', userId, async () => {
      subs = await q.subscriptionsOf(db, userId)
    })
    await Promise.allSettled(subs.map(sub => deliver(sub, payload, note)))
  }

  async function run() {
    for (let item = queue.shift(); item && !stopped; item = queue.shift()) {
      try {
        await send(item.userId, item.note)
      } catch (e) {
        log.error(`ошибка отправки уведомления: ${describeError(e)}`)
      }
    }
    running = undefined
  }

  return {
    enabled: true,
    publicKey,
    notify(userId, note) {
      if (closed) return false
      if (queue.length >= QUEUE_MAX) {
        log.warn(`очередь уведомлений переполнена — «${note.title}» не отправлено`)
        return false
      }
      queue.push({ userId, note })
      running ??= run()
      return true
    },
    async close() {
      closed = true
      if (running) {
        let timer: NodeJS.Timeout | undefined
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, drainMs)
        })
        await Promise.race([running, timeout])
        clearTimeout(timer)
      }
      stopped = true
      queue.length = 0 // не успели — бросаем: после остановки база закрыта
    },
  }
}
