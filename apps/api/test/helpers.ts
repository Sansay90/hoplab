import { z } from 'zod'
import { buildApp } from '../src/app'
import { deviceBrews } from '../src/brews'
import { createHub } from '../src/brewery'
import type { BuildOptions } from '../src/app'
import { loadConfig } from '../src/config'
import { createDb } from '../src/db'
import { createEventBus } from '../src/events'
import { createAuthLimits } from '../src/throttle'
import type { Deps } from '../src/deps'
import type { Mailer } from '../src/mail'
import { createImageGate } from '../src/photos'
import type { PushNote, Pusher } from '../src/push'
import { createScheduler } from '../src/scheduler'
import type { SchedulerLog } from '../src/scheduler'
import type { Config } from '../src/config'

const testConfig = (env: Record<string, string> = {}): Config => loadConfig(env)

/** Почта для тестов: письма не уходят, а копятся здесь. */
export function createOutbox() {
  const letters: { to: string; subject: string; text: string }[] = []
  const mailer: Mailer = { send: (to, subject, text) => void letters.push({ to, subject, text }) }
  return {
    mailer,
    letters,
    /** Токен из последней ссылки вида /verify?token=… или /reset?token=… */
    link(kind: 'verify' | 'reset') {
      for (const letter of letters.toReversed()) {
        const found = new RegExp(`/${kind}\\?token=(\\S+)`).exec(letter.text)
        if (found) return found[1]
      }
      return undefined
    },
  }
}

/** Push для тестов: ничего не отправляется, а «отправленное» копится здесь (без ключа VAPID — enabled: false). */
export function createPushOutbox(enabled = true) {
  const sent: { userId: string; note: PushNote }[] = []
  const pusher: Pusher = {
    enabled,
    publicKey: enabled ? 'test-public-key' : null,
    notify: (userId, note) => {
      if (enabled) sent.push({ userId, note })
      return enabled
    },
    close: () => Promise.resolve(),
  }
  return { pusher, sent }
}

/** Планировщик для тестов: не запущен — задачи выполняются явно (jobs.run), гонок с тестом нет; журнал копится здесь. */
export function createTestJobs(options: { everyMs?: Parameters<typeof createScheduler>[0]['everyMs']; closeTimeoutMs?: number } = {}) {
  const logged: { level: 'info' | 'error'; message: string; error?: unknown }[] = []
  const log: SchedulerLog = {
    info: message => void logged.push({ level: 'info', message }),
    error: (message, error) => void logged.push({ level: 'error', message, error }),
  }
  return { jobs: createScheduler({ log, ...options }), logged }
}

export type TestApp = Awaited<ReturnType<typeof makeApp>>

/** Приложение для теста: журнал выключен; пробные маршруты регистрируются до первого запроса. База — пул без
 *  соединений (pg подключается по первому запросу): тестам без базы Postgres не нужен; для тестов базы — db. */
export async function makeApp(
  env: Record<string, string> = {},
  db = createDb('postgresql://hoplab@127.0.0.1:1/none'),
  extra: Partial<Pick<Deps, 'mailer' | 'limits' | 'pusher' | 'events' | 'images' | 'hub' | 'jobs'>> = {},
  options: BuildOptions = {},
) {
  const app = await buildApp({
    config: testConfig(env), db, mailer: createOutbox().mailer, limits: createAuthLimits(),
    events: createEventBus(), pusher: createPushOutbox().pusher, images: createImageGate(),
    hub: createHub({ db, brews: deviceBrews }), jobs: createTestJobs().jobs, ...extra,
  }, { logger: false, ...options })
  app.post('/api/echo', {
    schema: { body: z.object({ name: z.string().min(2), count: z.number().int().optional() }) },
  }, request => request.body)
  app.get('/api/search', { schema: { querystring: z.object({ limit: z.coerce.number().int().min(1) }) } }, () => ({ ok: true }))
  app.get('/api/item/:n', { schema: { params: z.object({ n: z.coerce.number().int() }) } }, () => ({ ok: true }))
  app.get('/api/needs-header', { schema: { headers: z.object({ 'x-token': z.string() }) } }, () => ({ ok: true }))
  app.get('/api/ip', request => ({ ip: request.ip }))
  return app
}

/** Браузер одного человека: своя cookie входа. Ответ — { status, body, headers }. */
export function createClient(app: TestApp) {
  let cookie: string | undefined
  async function request(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = Buffer.isBuffer(body)
    const res = await app.inject({
      method,
      url: `/api${url}`,
      payload: raw ? body : body as object | undefined,
      headers: { ...(cookie ? { cookie } : {}), ...headers },
    })
    for (const set of res.cookies) {
      cookie = set.value ? `${set.name}=${set.value}` : undefined
    }
    const json = res.headers['content-type']?.toString().includes('json') ? res.json() : undefined
    return { status: res.statusCode, body: json, headers: res.headers, raw: res.rawPayload }
  }
  return {
    request,
    get: (url: string, headers?: Record<string, string>) => request('GET', url, undefined, headers),
    post: (url: string, body?: unknown, headers?: Record<string, string>) => request('POST', url, body, headers),
    put: (url: string, body?: unknown, headers?: Record<string, string>) => request('PUT', url, body, headers),
    patch: (url: string, body?: unknown) => request('PATCH', url, body),
    delete: (url: string) => request('DELETE', url),
    /** Регистрация; me — тело ответа. */
    async signup(email: string, password = 'password123', name?: string) {
      const res = await request('POST', '/auth/register', { email, password, ...(name ? { name } : {}) })
      return res
    },
    get cookie() {
      return cookie
    },
  }
}
export type Client = ReturnType<typeof createClient>
