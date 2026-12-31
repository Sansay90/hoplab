// Отправка Web Push: очередь в памяти с ограничением, одна отправка за раз, свой цикл — пивоварня и интерфейс не
// ждут push-сервисов (service/app/push/pusher.py). Ключ сервера — VAPID_PRIVATE_KEY (новый: команда vapid); без него
// уведомления выключены. Подписка, которую отозвал браузер (404 / 410), удаляется. Очередь теряется при падении
// процесса — как и раньше, допустимо (план, раздел 5).
import { createECDH } from 'node:crypto'
import { generateVAPIDKeys, sendNotification } from 'web-push'
import type { Config } from '../config'
import { ConfigError } from '../config'
import type { Db } from '../db'
import * as q from './queries'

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
  /** Поставить уведомление в очередь всем устройствам пользователя. Не блокирует и не бросает. */
  notify: (userId: string, note: PushNote) => void
  /** Дослать очередь (не дольше SEND_TIMEOUT_MS) и остановиться. */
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

const SEND_TIMEOUT_MS = 10_000
const QUEUE_MAX = 100
const GONE = [404, 410]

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

export function createPusher(db: Db, vapid: Config['vapid'], log: PushLog, transport: Transport = sendNotification): Pusher {
  if (!vapid.privateKey) {
    log.warn('уведомления выключены: нет VAPID_PRIVATE_KEY (новый ключ — команда vapid)')
    return { enabled: false, publicKey: null, notify: () => undefined, close: () => Promise.resolve() }
  }
  const publicKey = publicKeyOf(vapid.privateKey)
  const vapidDetails = { subject: vapid.subject, publicKey, privateKey: vapid.privateKey }
  const queue: { userId: string; note: PushNote }[] = []
  let running: Promise<void> | undefined
  let closed = false

  async function deliver(sub: q.Subscription, payload: string, note: PushNote) {
    const host = new URL(sub.endpoint).hostname
    try {
      await transport({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
        vapidDetails, TTL: note.urgent ? 600 : 3600, urgency: note.urgent ? 'high' : 'normal', timeout: SEND_TIMEOUT_MS,
      })
      await q.touchSubscription(db, sub.id)
    } catch (e) {
      const status = statusOf(e)
      if (status !== undefined && GONE.includes(status)) {
        log.info(`подписка ${host} отозвана (${status}) — удаляю`)
        await q.deleteSubscription(db, sub.userId, sub.endpoint)
      } else {
        log.warn(`уведомление на ${host} не доставлено: ${status ?? (e instanceof Error ? e.message : String(e))}`)
      }
    }
  }

  async function send(userId: string, note: PushNote) {
    const payload = JSON.stringify(note)
    for (const sub of await q.subscriptionsOf(db, userId)) await deliver(sub, payload, note)
  }

  async function run() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        await send(item.userId, item.note)
      } catch (e) {
        log.error(`ошибка отправки уведомления: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    running = undefined
  }

  return {
    enabled: true,
    publicKey,
    notify(userId, note) {
      if (closed) return
      if (queue.length >= QUEUE_MAX) {
        log.warn(`очередь уведомлений переполнена — «${note.title}» не отправлено`)
        return
      }
      queue.push({ userId, note })
      running ??= run()
    },
    async close() {
      closed = true
      if (!running) return
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SEND_TIMEOUT_MS + 1000)
      })
      await Promise.race([running, timeout])
      clearTimeout(timer)
      queue.length = 0 // не успели — бросаем: после остановки база закрыта
    },
  }
}
