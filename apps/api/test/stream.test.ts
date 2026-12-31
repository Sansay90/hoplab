// Поток SSE (/api/stream) и шина событий. Поток проверяется на настоящем сервере на случайном порту; цикл событий
// Python (service/tests/test_streams.py — публикация из другого потока) в Node смысла не имеет: потоков нет.
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createDb } from '../src/db'
import { createEventBus } from '../src/events'
import type { BusMessage, EventBus } from '../src/events'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import type { Client, TestApp } from './helpers'
import { makeApp } from './helpers'
import { MAX_BUFFER_BYTES, PING_MS, RETRY_MS } from '../src/streams/service'
import { people, publishedRecipe } from './recipe'

it('пинг раз в 15 с, переподключение через 2 с — как у Python', () => {
  expect([PING_MS, RETRY_MS]).toEqual([15_000, 2000])
})

describe('шина событий', () => {
  const listener = () => {
    const got: BusMessage[] = []
    let closed = 0
    return { got, closed: () => closed, subscriber: { send: (m: BusMessage) => void got.push(m), close: () => void closed++ } }
  }

  it('сообщение — только вкладкам своего пользователя; отписка работает', () => {
    const bus = createEventBus()
    const [a1, a2, b] = [listener(), listener(), listener()]
    const off = bus.subscribe('a', a1.subscriber)
    bus.subscribe('a', a2.subscriber)
    bus.subscribe('b', b.subscriber)
    bus.publish('a', { type: 'notice', data: {} })
    bus.publish('a', { type: 'brew', data: { id: 'b1' } })
    expect(a1.got).toEqual([{ type: 'notice', data: {} }, { type: 'brew', data: { id: 'b1' } }])
    expect(a2.got).toHaveLength(2)
    expect(b.got).toEqual([])
    off()
    bus.publish('a', { type: 'notice', data: {} })
    expect(a1.got).toHaveLength(2)
    expect(a2.got).toHaveLength(3)
    bus.publish('никто', { type: 'notice', data: {} }) // некому — не ошибка
  })

  it('упавший подписчик не мешает остальным и публикующему', () => {
    const bus = createEventBus()
    const ok = listener()
    bus.subscribe('a', { send: () => {
      throw new Error('вкладка отвалилась')
    }, close: () => undefined })
    bus.subscribe('a', ok.subscriber)
    expect(() => bus.publish('a', { type: 'notice', data: {} })).not.toThrow()
    expect(ok.got).toHaveLength(1)
  })

  it('close() закрывает всех, повторный вызов безвреден, новые подписчики закрываются сразу', () => {
    const bus = createEventBus()
    const [a, b] = [listener(), listener()]
    bus.subscribe('a', a.subscriber)
    bus.subscribe('b', b.subscriber)
    bus.close()
    bus.close()
    expect([a.closed(), b.closed()]).toEqual([1, 1])
    const late = listener()
    bus.subscribe('a', late.subscriber)()
    expect(late.closed()).toBe(1)
    bus.publish('a', { type: 'notice', data: {} })
    expect(a.got).toEqual([])
  })
})

/** Открытый поток SSE глазами вкладки: накопленный текст и ожидание нужного куска. */
async function openStream(url: string, cookie: string | undefined, extra: Record<string, string> = {}) {
  const abort = new AbortController()
  const res = await fetch(url, { headers: { ...(cookie ? { cookie } : {}), ...extra }, signal: abort.signal })
  const reader = res.body?.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let ended = false
  const pump = (async () => {
    try {
      for (;;) {
        const chunk = await reader?.read()
        if (!chunk || chunk.done) break
        text += decoder.decode(chunk.value, { stream: true })
      }
    } catch {
      // оборвали сами
    }
    ended = true
  })()
  async function until(part: string, ms = 3000) {
    const deadline = Date.now() + ms
    while (!text.includes(part)) {
      if (Date.now() > deadline) throw new Error(`не дождались «${part}», пришло: ${JSON.stringify(text)}`)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  return {
    res, until, abort,
    get text() {
      return text
    },
    get ended() {
      return ended
    },
    finished: () => pump,
  }
}

describeDb('поток SSE', () => {
  const db = useTestDb()
  const open: { abort: AbortController }[] = []
  const apps: TestApp[] = []

  afterEach(async () => {
    for (const s of open.splice(0)) s.abort.abort()
    for (const app of apps.splice(0)) await app.close()
  })

  /** Приложение на случайном порту со своим пулом базы (app.close() закрывает пул). */
  async function serve(extra: { events?: EventBus } = {}, ssePingMs?: number) {
    const own = createDb(testDatabaseUrl() ?? '')
    const app = await makeApp({}, own, extra, ssePingMs === undefined ? {} : { ssePingMs })
    apps.push(app)
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    return { app, base: `http://127.0.0.1:${port}/api` }
  }

  const connect = async (base: string, client: Client, extra: Record<string, string> = {}) => {
    const stream = await openStream(`${base}/stream`, client.cookie, extra)
    open.push(stream)
    return stream
  }

  it('без входа — 401', async () => {
    const { base } = await serve()
    const res = await fetch(`${base}/stream`)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ detail: 'войдите' })
  })

  it('подключение: заголовки, retry: 2000; комментарий к рецепту — notice автору, и только ему', async () => {
    const { base } = await serve()
    // люди из people() живут в своём приложении; на этом сервере входят по тем же cookie (сессии — в общей базе)
    const { owner, second } = await people(db())
    const ownerStream = await connect(base, owner, { origin: 'http://localhost:3000' })
    const secondStream = await connect(base, second)
    expect(ownerStream.res.status).toBe(200)
    expect(ownerStream.res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(ownerStream.res.headers.get('cache-control')).toBe('no-cache')
    expect(ownerStream.res.headers.get('x-accel-buffering')).toBe('no')
    expect(ownerStream.res.headers.get('access-control-allow-origin')).toBe('http://localhost:3000')
    expect(ownerStream.res.headers.get('access-control-allow-credentials')).toBe('true')
    // сразу после retry — свежее состояние пивоварни (пивоварни нет — «не в сети»), как у Python
    await ownerStream.until('retry: 2000\n\nevent: state\ndata: {"online":false')
    await secondStream.until('retry: 2000\n\nevent: state\ndata: {"online":false')
    await secondStream.until('"energy":{"wh":0,"watts":0}}\n\n')                       // кадр целиком
    const opening = secondStream.text

    // комментарий пишем через этот же сервер: уведомление публикуется в его шину
    const rid = await publishedRecipe(owner)
    const posted = await fetch(`${base}/recipes/${rid}/comments`, {
      method: 'POST', headers: { 'cookie': second.cookie ?? '', 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Привет' }),
    })
    expect(posted.status).toBe(200)
    await ownerStream.until('event: notice\ndata: {}\n\n')
    expect(secondStream.text).toBe(opening) // автору комментария о своём не сообщают
  })

  it('пинг раз в заданный интервал', async () => {
    const { base } = await serve({}, 40)
    const { owner } = await people(db())
    const stream = await connect(base, owner)
    await stream.until(': ping\n\n: ping\n\n') // второй пинг — тем же потоком, подряд
    expect(stream.text.startsWith('retry: 2000\n\n')).toBe(true)
  })

  it('кадры других событий (brew, event; state — так же) — как у Python', async () => {
    const events = createEventBus()
    const { base } = await serve({ events })
    const { owner } = await people(db())
    const stream = await connect(base, owner)
    await stream.until('retry: 2000')
    const me = (await owner.get('/auth/me')).body.id as string
    events.publish(me, { type: 'brew', data: { id: 'b-1' } })
    events.publish(me, { type: 'event', data: { kind: 'end', text: 'Готово' } })
    await stream.until('event: event\ndata: {"kind":"end","text":"Готово"}\n\n')
    expect(stream.text).toContain('event: brew\ndata: {"id":"b-1"}\n\n')
  })

  it('вкладку закрыли — подписка и таймер уходят', async () => {
    let active = 0
    const inner = createEventBus()
    const events: EventBus = {
      publish: inner.publish,
      close: inner.close,
      subscribe(userId, subscriber) {
        active++
        const off = inner.subscribe(userId, subscriber)
        return () => {
          active--
          off()
        }
      },
    }
    const { base } = await serve({ events }, 20)
    const { owner } = await people(db())
    const stream = await connect(base, owner)
    await stream.until('retry: 2000')
    expect(active).toBe(1)
    stream.abort.abort()
    await stream.finished()
    const deadline = Date.now() + 3000
    while (active !== 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    expect(active).toBe(0)
  })

  it('app.close() обрывает потоки и не зависает', async () => {
    const { app, base } = await serve({}, 20)
    const { owner, second } = await people(db())
    const [a, b] = [await connect(base, owner), await connect(base, second)]
    await a.until('retry: 2000')
    await b.until('retry: 2000')
    const started = Date.now()
    await app.close()
    apps.splice(apps.indexOf(app), 1)
    expect(Date.now() - started).toBeLessThan(3000)
    await Promise.all([a.finished(), b.finished()])
    expect([a.ended, b.ended]).toEqual([true, true])
  })

  /** Вкладка, которая подключилась и больше не читает: сырой сокет с приостановленным приёмом. */
  async function stuckTab(base: string, client: Client) {
    const { port } = new URL(base)
    const socket = net.connect(Number(port), '127.0.0.1')
    await new Promise<void>(resolve => socket.once('connect', resolve))
    socket.write(`GET /api/stream HTTP/1.1\r\nHost: x\r\ncookie: ${client.cookie ?? ''}\r\n\r\n`)
    socket.pause()
    return socket
  }

  /** Шина, которая считает открытые подписки. */
  function countingBus() {
    const inner = createEventBus()
    const state = { active: 0 }
    const events: EventBus = {
      publish: inner.publish,
      close: inner.close,
      subscribe(userId, subscriber) {
        state.active++
        const off = inner.subscribe(userId, subscriber)
        return () => {
          state.active--
          off()
        }
      },
    }
    return { events, state, inner }
  }

  const until = async (check: () => boolean, ms = 5000) => {
    const deadline = Date.now() + ms
    while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
  }

  it('вкладка не читает: буфер ограничен, при превышении соединение закрывается (вкладка переподключится сама)', async () => {
    const { events, state } = countingBus()
    const { base } = await serve({ events }, 60_000)
    const { owner } = await people(db())
    const socket = await stuckTab(base, owner)
    await until(() => state.active === 1)
    const me = (await owner.get('/auth/me')).body.id as string
    const chunk = 'я'.repeat(200_000) // ~400 КБ в кадре
    // сокет и ядро принимают несколько мегабайт, потом буфер растёт в процессе: 40 кадров — заведомо больше предела
    for (let i = 0; i < 40; i++) events.publish(me, { type: 'state', data: { chunk } })
    await until(() => state.active === 0)
    expect(state.active).toBe(0)
    expect(MAX_BUFFER_BYTES).toBe(1024 * 1024)
    socket.destroy()
  }, 20_000)

  it('app.close() не ждёт вкладку, которая не читает', async () => {
    const { events, state } = countingBus()
    const { app, base } = await serve({ events }, 60_000)
    const { owner } = await people(db())
    const socket = await stuckTab(base, owner)
    await until(() => state.active === 1)
    const me = (await owner.get('/auth/me')).body.id as string
    for (let i = 0; i < 6; i++) events.publish(me, { type: 'state', data: { chunk: 'я'.repeat(200_000) } })
    const started = Date.now()
    await app.close()
    apps.splice(apps.indexOf(app), 1)
    expect(Date.now() - started).toBeLessThan(3000)
    socket.destroy()
  }, 20_000)
})
