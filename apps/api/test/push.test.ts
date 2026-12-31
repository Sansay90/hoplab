// Подписки на Web Push и отправитель (service/app/push/router.py, pusher.py; в Python-тестах — только подмена
// отправителя, здесь отправитель проверяется отдельно, с подменой транспорта: настоящие push никуда не уходят).
import { generateVAPIDKeys } from 'web-push'
import { describe, expect, it } from 'vitest'
import { ConfigError } from '../src/config'
import { createDb } from '../src/db'
import { pushSubscriptions } from '../src/db/schema'
import { createPusher, newPrivateKey } from '../src/push'
import type { PushLog, Transport } from '../src/push'
import { allowedEndpoint } from '../src/push/service'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { createPushOutbox, createClient, makeApp } from './helpers'
import { people } from './recipe'

const FCM = 'https://fcm.googleapis.com/fcm/send/abc'
const MOZILLA = 'https://updates.push.services.mozilla.com/wpush/v2/xyz'
const keys = { p256dh: 'BKey', auth: 'authKey' }

describe('адрес подписки', () => {
  it('только push-сервисы браузеров по https', () => {
    expect(allowedEndpoint(FCM)).toBe(true)
    expect(allowedEndpoint(MOZILLA)).toBe(true)
    expect(allowedEndpoint('https://wns2-par02p.notify.windows.com/w/?token=1')).toBe(true)
    expect(allowedEndpoint('https://web.push.apple.com/abc')).toBe(true)
    expect(allowedEndpoint('http://fcm.googleapis.com/x')).toBe(false)
    expect(allowedEndpoint('https://evil.example.com/x')).toBe(false)
    expect(allowedEndpoint('https://fcm.googleapis.com.evil.example/x')).toBe(false)
    expect(allowedEndpoint('http://127.0.0.1:8000/internal')).toBe(false)
    expect(allowedEndpoint('не адрес')).toBe(false)
  })
})

describe('ключ VAPID', () => {
  it('новый ключ — 32 байта base64url, пара совпадает с web-push', () => {
    const key = newPrivateKey()
    expect(Buffer.from(key, 'base64url')).toHaveLength(32)
    expect(key).toMatch(/^[\w-]{43}$/)
  })

  it('без ключа уведомления выключены; кривой ключ — ConfigError', () => {
    const logs: string[] = []
    const log: PushLog = { info: m => void logs.push(m), warn: m => void logs.push(m), error: m => void logs.push(m) }
    const off = createPusher(null as never, { privateKey: '', subject: 'mailto:a@b.c' }, log)
    expect(off).toMatchObject({ enabled: false, publicKey: null })
    expect(logs[0]).toMatch(/уведомления выключены/)
    expect(() => createPusher(null as never, { privateKey: 'коротко', subject: 'mailto:a@b.c' }, log)).toThrow(ConfigError)
    expect(() => createPusher(null as never, { privateKey: Buffer.alloc(32).toString('base64url'), subject: 'mailto:a@b.c' }, log)).toThrow(ConfigError)
  })
})

describeDb('подписки', () => {
  const db = useTestDb()

  it('ключ, подписка, проверочное уведомление, отписка — только для вошедших', async () => {
    const { owner, second, guest, pushes } = await people(db())
    expect((await guest.get('/push/key')).status).toBe(401)
    expect((await guest.post('/push/subscriptions', { endpoint: FCM, keys })).status).toBe(401)
    expect((await guest.post('/push/test')).status).toBe(401)

    expect((await owner.get('/push/key')).body).toEqual({ publicKey: 'test-public-key' })
    expect((await owner.post('/push/subscriptions', { endpoint: FCM, keys, userAgent: 'Firefox' })).body).toEqual({ ok: true })
    expect((await owner.post('/push/subscriptions', { endpoint: MOZILLA, keys })).body).toEqual({ ok: true })
    const rows = await db().select().from(pushSubscriptions)
    expect(rows.map(r => r.endpoint).toSorted()).toEqual([FCM, MOZILLA].toSorted())
    expect(rows.find(r => r.endpoint === FCM)?.userAgent).toBe('Firefox')

    expect((await owner.post('/push/test')).body).toEqual({ devices: 2 })
    expect(pushes.map(p => p.note)).toEqual([{ title: 'Уведомления работают', body: 'Так придут подсказки, закладки и конец программы', tag: 'test' }])
    expect((await second.post('/push/test')).body).toEqual({ devices: 0 })

    // чужую подписку не отписать
    expect((await second.request('DELETE', '/push/subscriptions', { endpoint: FCM })).body).toEqual({ ok: true })
    expect((await owner.post('/push/test')).body).toEqual({ devices: 2 })
    expect((await owner.request('DELETE', '/push/subscriptions', { endpoint: FCM })).body).toEqual({ ok: true })
    expect((await owner.post('/push/test')).body).toEqual({ devices: 1 })
  })

  it('адрес не push-сервиса — 400; ошибки тела — 422; повторная подписка того же браузера переходит к новому пользователю', async () => {
    const { owner, second } = await people(db())
    const bad = await owner.post('/push/subscriptions', { endpoint: 'https://evil.example.com/x', keys })
    expect(bad.status).toBe(400)
    expect(bad.body.detail).toBe('адрес подписки не принадлежит push-сервису браузера')
    const invalid = await owner.post('/push/subscriptions', { endpoint: FCM })
    expect(invalid.status).toBe(422)
    expect(invalid.body.detail[0].loc).toEqual(['body', 'keys'])

    await owner.post('/push/subscriptions', { endpoint: FCM, keys })
    await second.post('/push/subscriptions', { endpoint: FCM, keys: { p256dh: 'B2', auth: 'a2' } })
    const rows = await db().select().from(pushSubscriptions)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ p256dh: 'B2', auth: 'a2' })
    expect((await owner.post('/push/test')).body).toEqual({ devices: 0 })
    expect((await second.post('/push/test')).body).toEqual({ devices: 1 })
  })

  it('без ключа VAPID на сервере — 503 (раньше разбора тела), для гостя — 401', async () => {
    const off = createPushOutbox(false)
    const app = await makeApp({}, db(), { pusher: off.pusher })
    const [owner, guest] = [createClient(app), createClient(app)]
    await owner.signup('a@test.local', 'password123', 'owner')
    for (const res of [
      await owner.get('/push/key'), await owner.post('/push/subscriptions', { мусор: 1 }),
      await owner.request('DELETE', '/push/subscriptions', {}), await owner.post('/push/test'),
    ]) {
      expect(res.status).toBe(503)
      expect(res.body.detail).toBe('уведомления не настроены на сервере: нет VAPID_PRIVATE_KEY')
    }
    expect((await guest.get('/push/key')).status).toBe(401)
  })
})

describeDb('отправитель', () => {
  const db = useTestDb()
  const pair = generateVAPIDKeys()
  const vapid = { privateKey: pair.privateKey, subject: 'mailto:hoplab@example.com' }

  async function setup(transport: Transport, vapidConfig = vapid) {
    const { owner, second } = await people(db())
    const [a, b] = [(await owner.get('/auth/me')).body.id as string, (await second.get('/auth/me')).body.id as string]
    const logs: string[] = []
    const log: PushLog = { info: m => void logs.push(`info: ${m}`), warn: m => void logs.push(`warn: ${m}`), error: m => void logs.push(`error: ${m}`) }
    const pusher = createPusher(db(), vapidConfig, log, transport)
    const subscribe = (userId: string, endpoint: string) =>
      db().insert(pushSubscriptions).values({ userId, endpoint, p256dh: 'p', auth: 'a' })
    return { a, b, logs, pusher, subscribe }
  }

  const endpoints = async () => (await db().select().from(pushSubscriptions)).map(r => r.endpoint).toSorted()

  it('открытый ключ выводится из закрытого; уведомление уходит на все устройства человека, чужим — нет', async () => {
    const sent: { endpoint: string; payload: string; options: Parameters<Transport>[2] }[] = []
    const { a, b, pusher, subscribe } = await setup((sub, payload, options) => {
      sent.push({ endpoint: sub.endpoint, payload, options })
      return Promise.resolve()
    })
    expect(pusher).toMatchObject({ enabled: true, publicKey: pair.publicKey })
    await subscribe(a, FCM)
    await subscribe(a, MOZILLA)
    await subscribe(b, 'https://fcm.googleapis.com/fcm/send/other')

    pusher.notify(a, { title: 'Заголовок', body: 'Текст', tag: 'x', url: '/recipes/1' })
    await pusher.close()
    expect(sent.map(s => s.endpoint).toSorted()).toEqual([FCM, MOZILLA].toSorted())
    expect(JSON.parse(sent[0]?.payload ?? '')).toEqual({ title: 'Заголовок', body: 'Текст', tag: 'x', url: '/recipes/1' })
    expect(sent[0]?.options).toMatchObject({
      TTL: 3600, urgency: 'normal', timeout: 10_000,
      vapidDetails: { subject: 'mailto:hoplab@example.com', publicKey: pair.publicKey, privateKey: pair.privateKey },
    })
  })

  it('срочное: TTL 10 мин и urgency high, кнопка действия — в тексте', async () => {
    const sent: { payload: string; options: Parameters<Transport>[2] }[] = []
    const { a, pusher, subscribe } = await setup((_sub, payload, options) => {
      sent.push({ payload, options })
      return Promise.resolve()
    })
    await subscribe(a, FCM)
    pusher.notify(a, { title: 'Засыпьте солод', body: 'Подтвердите', tag: 'alert', urgent: true, action: { title: 'Подтвердить', path: '/api/alert/confirm' } })
    await pusher.close()
    expect(sent[0]?.options).toMatchObject({ TTL: 600, urgency: 'high' })
    expect(JSON.parse(sent[0]?.payload ?? '')).toMatchObject({ urgent: true, action: { title: 'Подтвердить', path: '/api/alert/confirm' } })
  })

  it('доставленное обновляет lastSeenAt; отозванная подписка (404 / 410) удаляется, остальные ошибки — нет', async () => {
    const statuses: Record<string, number | undefined> = { [FCM]: 410, [MOZILLA]: 500, 'https://fcm.googleapis.com/fcm/send/gone': 404 }
    const { a, logs, pusher, subscribe } = await setup((sub) => {
      const statusCode = statuses[sub.endpoint]
      return statusCode === undefined ? Promise.resolve() : Promise.reject(Object.assign(new Error('push'), { statusCode }))
    })
    await subscribe(a, FCM)
    await subscribe(a, MOZILLA)
    await subscribe(a, 'https://fcm.googleapis.com/fcm/send/gone')
    await subscribe(a, 'https://fcm.googleapis.com/fcm/send/ok')
    await db().update(pushSubscriptions).set({ lastSeenAt: new Date(0) })

    pusher.notify(a, { title: 'T', body: 'B', tag: 't' })
    await pusher.close()
    expect(await endpoints()).toEqual([MOZILLA, 'https://fcm.googleapis.com/fcm/send/ok'].toSorted())
    expect(logs.filter(l => l.startsWith('info:'))).toHaveLength(2)
    expect(logs.some(l => l.includes('updates.push.services.mozilla.com не доставлено: 500'))).toBe(true)
    const seen = Object.fromEntries((await db().select().from(pushSubscriptions)).map(r => [r.endpoint, r.lastSeenAt.getTime()]))
    expect(seen['https://fcm.googleapis.com/fcm/send/ok']).toBeGreaterThan(Date.now() - 60_000)
    expect(seen[MOZILLA]).toBe(0)
  })

  it('сбой сети не роняет очередь: следующее уведомление уходит', async () => {
    const sent: string[] = []
    let fail = true
    const { a, logs, pusher, subscribe } = await setup((sub) => {
      if (fail) {
        fail = false
        return Promise.reject(new Error('ECONNRESET'))
      }
      sent.push(sub.endpoint)
      return Promise.resolve()
    })
    await subscribe(a, FCM)
    pusher.notify(a, { title: '1', body: '', tag: '1' })
    pusher.notify(a, { title: '2', body: '', tag: '2' })
    await pusher.close()
    expect(sent).toEqual([FCM])
    expect(logs.some(l => l.includes('ECONNRESET'))).toBe(true)
  })

  it('очередь ограничена: сверх 100 — не принимается, с предупреждением; после close — молча', async () => {
    let release = () => undefined as void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const sent: string[] = []
    const { a, logs, pusher, subscribe } = await setup(async (sub, payload) => {
      await gate
      sent.push(`${sub.endpoint} ${(JSON.parse(payload) as { tag: string }).tag}`)
    })
    await subscribe(a, FCM)
    for (let i = 0; i < 105; i++) pusher.notify(a, { title: `№${i}`, body: '', tag: `n${i}` })
    // первое ушло в работу и ждёт ворота, в очереди — 100 следующих; ещё четыре — сверх
    expect(logs.filter(l => l.includes('очередь уведомлений переполнена'))).toHaveLength(4)
    release()
    await pusher.close()
    expect(sent).toHaveLength(101)
    pusher.notify(a, { title: 'после', body: '', tag: 'late' })
    expect(logs.filter(l => l.includes('переполнена'))).toHaveLength(4)
  })

  it('app.close() досылает очередь до закрытия базы', async () => {
    const sent: string[] = []
    const { owner } = await people(db())
    const me = (await owner.get('/auth/me')).body.id as string
    await db().insert(pushSubscriptions).values({ userId: me, endpoint: FCM, p256dh: 'p', auth: 'a' })
    // своё приложение со своим пулом: его закрытие не должно трогать базу теста
    const own = createDb(testDatabaseUrl() ?? '')
    const log: PushLog = { info: () => undefined, warn: () => undefined, error: () => undefined }
    const pusher = createPusher(own, vapid, log, (sub) => {
      sent.push(sub.endpoint)
      return Promise.resolve()
    })
    const app = await makeApp({}, own, { pusher })
    pusher.notify(me, { title: 'T', body: 'B', tag: 't' })
    await app.close()
    expect(sent).toEqual([FCM])
  })
})
