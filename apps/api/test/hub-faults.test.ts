// Хаб агентов — сбои и пределы: ошибка данных в пачке, повтор после перезапуска сервиса (commit прошёл, ack не
// дошёл), медленная база (очередь ограничена), остановка в срок, команды при остановке, гонка первых hello, токен,
// выданный Python-сервисом. Настоящий сервис на порту, настоящий Postgres, агент — TS-клиент протокола.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { NO_BREWS } from '../src/brewery'
import type { BrewJournal, HubMessage, HubOptions } from '../src/brewery'
import { agents, devices } from '../src/db/schema'
import { Offline } from '../src/errors'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { eventually, LIMITS, TestAgent, waitFor } from './support/agent'
import type { AgentOptions } from './support/agent'
import { deviceRows, equipmentRows, eventRows, newAgent, newUser, temps } from './support/data'
import { Proxy } from './support/proxy'
import { PythonAgent } from './support/python-agent'
import { TestServer } from './support/server'

/** Затвор: запись в шве партий ждёт, пока тест его не откроет, — «медленная база». */
function gate() {
  const box: { open?: () => void } = {}
  const opened = new Promise<void>((resolve) => {
    box.open = resolve
  })
  return { wait: () => opened, open: () => box.open?.() }
}

/** Шов партий, у которого brewOf ждёт затвор для варки 'slow' и считает вызовы. */
function slowJournal(g: { wait: () => Promise<void> }) {
  const calls = { brewOf: 0 }
  const journal: BrewJournal = {
    ...NO_BREWS,
    brewOf: async (_tx, _device, id) => {
      calls.brewOf += 1
      if (id === 'slow') await g.wait()
      return null
    },
  }
  return { journal, calls }
}

describeDb('хаб агентов: сбои и пределы', () => {
  const db = useTestDb()
  const cleanup: (() => Promise<unknown> | unknown)[] = []

  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn()
  })

  async function server(options: Omit<HubOptions, 'db'> = {}) {
    const s = await new TestServer(testDatabaseUrl() ?? '', options).start()
    cleanup.push(() => s.stop())
    return s
  }

  function agent(url: string, token: string, options?: AgentOptions) {
    const a = new TestAgent(url, token, options)
    cleanup.push(() => a.terminate())
    return a
  }

  async function online(options: Omit<HubOptions, 'db'> = {}) {
    const s = await server(options)
    const { userId, token } = await newAgent(db())
    const a = agent(s.agentUrl, token)
    await a.connect()
    return { s, a, userId, token, deviceId: a.deviceId! }
  }

  // ── 1. ошибка данных в пачке показаний ─────────────────────────────────────

  it('показание, которое база не примет, отбрасывается одно: соседи по пачке записаны, подтверждено всё', async () => {
    const { a } = await online({ readingFlushMs: 200 })
    a.reading(25)
    a.reading(26, { status: 'бит\u0000ый' })               // Postgres: 22021, нулевой байт в тексте
    const last = a.reading(27)
    await a.waitAck(last)
    expect(await temps(db())).toEqual([25, 27])
  })

  it('число вне диапазона колонки — не по схеме: не пишется, соседи записаны', async () => {
    const { a } = await online({ readingFlushMs: 200 })
    a.reading(30)
    a.reading(1e39)                                         // за пределами real: было бы 22003 на всю пачку
    a.reading(31, { step: 2 ** 40 })                        // за пределами integer
    a.reading(32, { at: 1e15 })                             // время, которого не примет timestamptz
    await a.waitAck(a.reading(33))
    expect(await temps(db())).toEqual([30, 33])
  })

  // ── 2. повтор после перезапуска сервиса ────────────────────────────────────

  it('commit прошёл, ack не дошёл, сервис перезапущен — повтор той же session не задваивается', async () => {
    const s = await server()
    const proxy = await new Proxy(s.port).start()
    cleanup.push(() => proxy.stop())
    const { token } = await newAgent(db())
    const a = agent(`ws://127.0.0.1:${proxy.port}/api/agent`, token)
    await a.connect()
    proxy.frozenDown = true                                 // ответы сервиса пропадают: ack не дойдёт
    a.reading(40)
    a.event('alert', 'Конец затирания', { alert: 'mashEnd' })
    await eventually(async () => (await temps(db())).length === 1 && (await eventRows(db())).length === 1, 5000, 'записано')
    expect((await deviceRows(db()))[0]).toMatchObject({ agentSession: a.session, agentSeq: 2 })
    expect(a.acked).toBe(0)
    proxy.drop()
    await s.restart()                                       // чистая память, тот же порт
    proxy.frozenDown = false
    await a.connect()                                       // та же session: неподтверждённое — заново
    await a.waitAck(2)
    a.reading(41)
    await a.waitAck(3)
    expect(await temps(db())).toEqual([40, 41])
    expect(await eventRows(db())).toHaveLength(1)
  })

  it('новый запуск агента после перезапуска сервиса — номера с начала, отметка прежнего запуска не мешает', async () => {
    const { s, a } = await online()
    await a.waitAck(a.reading(50))
    a.terminate()
    await s.restart()
    a.restart()
    await a.connect()
    await a.waitAck(a.reading(51))                          // seq 1 нового запуска — не повтор
    expect(await temps(db())).toEqual([50, 51])
  })

  // ── 3. медленная база: очередь ограничена ──────────────────────────────────

  it('медленная запись: очередь пивоварни не растёт сверх предела (чтение на паузе), потом всё доходит', async () => {
    const g = gate()
    const { journal } = slowJournal(g)
    const { s, a, deviceId } = await online({ brews: journal, maxQueue: 5 })
    const pad = 'x'.repeat(20_000)                          // ~3 сообщения на пакет TCP
    for (let i = 0; i < 40; i += 1) a.event('step', `Шаг ${i}`, { step: i, pad }, 'slow')
    await new Promise(r => setTimeout(r, 500))
    expect(s.hub.queued(deviceId)).toBeGreaterThanOrEqual(5)
    expect(s.hub.queued(deviceId)).toBeLessThan(15)        // предел + то, что уже было прочитано из пакета
    expect(await eventRows(db())).toEqual([])
    g.open()
    await a.waitAck(40, 15_000)
    expect(await eventRows(db())).toHaveLength(40)
    expect(s.hub.queued(deviceId)).toBe(0)
  })

  // ── 4 и 6. остановка: срок, начатая транзакция, команды ───────────────────

  it('остановка в срок: не начатое не пишется и не подтверждается, пул закрывается после начатой транзакции', async () => {
    const g = gate()
    const { journal, calls } = slowJournal(g)
    const { s, a } = await online({ brews: journal, closeTimeoutMs: 300 })
    a.event('step', 'Шаг 1', { step: 1 }, 'slow')          // транзакция начата и ждёт затвор
    a.event('step', 'Шаг 2', { step: 2 }, 'slow')          // стоит в очереди
    await waitFor(() => calls.brewOf === 1)
    const stopping = s.stop()
    const finished = { at: 0 }
    void stopping.then(() => {
      finished.at = Date.now()
    })
    expect((await a.closed)?.code).toBe(1001)               // срок вышел — агентам 1001, не дожидаясь базы
    await new Promise(r => setTimeout(r, 300))
    expect(finished.at).toBe(0)                             // app.close() ждёт: пул не закрыт, пока транзакция идёт
    const opened = Date.now()
    g.open()
    await stopping
    expect(finished.at - opened).toBeLessThan(2000)
    expect(calls.brewOf).toBe(1)                            // второе событие не начато
    expect((await eventRows(db())).map(e => e.data)).toEqual([{ step: 1 }])
    expect(a.acked).toBe(0)                                 // подтверждать было уже некому
  })

  it('при остановке ответ на отправленную команду принимается, новая команда — Offline', async () => {
    const g = gate()
    const { journal } = slowJournal(g)
    const { s, a, deviceId } = await online({ brews: journal, closeTimeoutMs: 5000 })
    a.onCommand = () => undefined
    const sent = s.hub.command(deviceId, 'pump', { on: true })
    const cmd = await a.next('command')
    a.event('step', 'Шаг 1', { step: 1 }, 'slow')          // очередь занята — остановка ждёт её
    await waitFor(() => s.hub.queued(deviceId) === 1)
    const hub = s.hub
    const stopping = s.stop()
    await waitFor(() => hub.closing)
    await expect(hub.command(deviceId, 'pump', { on: false })).rejects.toBeInstanceOf(Offline)
    a.send({ type: 'result', id: cmd.id, ok: true })
    expect(await sent).toMatchObject({ ok: true })
    g.open()
    await stopping
    expect(a.acked).toBe(1)
  })

  // ── 5. модель и ограничения из hello — по очереди ─────────────────────────

  it('старое device из очереди прежнего соединения не затирает модель и ограничения нового hello', async () => {
    const g = gate()
    const { journal } = slowJournal(g)
    const { s, a, token, deviceId } = await online({ brews: journal })
    a.event('step', 'Шаг 1', {}, 'slow')                   // запись стоит на медленной базе
    a.record({ type: 'device', model: '14', limits: LIMITS }) // старое: за ней в очереди
    await waitFor(() => s.hub.queued(deviceId) === 2)
    a.terminate()
    const fresh = { ...LIMITS, maxWatts: 3500 }
    const b = agent(s.agentUrl, token)                      // новый запуск агента уже знает новую модель
    await b.connect({ model: '15', limits: fresh })
    g.open()
    await waitFor(() => s.hub.queued(deviceId) === 0)
    await eventually(async () => (await deviceRows(db()))[0]?.model === '15', 3000, 'модель из hello')
    expect((await deviceRows(db()))[0]).toMatchObject({ model: '15', limits: fresh })
  })

  // ── 7. дополнительные поля события ─────────────────────────────────────────

  it('неизвестные поля события сохраняются в events.data и уходят подписчикам; слишком большое — не пишется', async () => {
    const { s, a } = await online()
    const seen: HubMessage[] = []
    s.hub.subscribe((_id, msg) => seen.push(msg))
    await a.waitAck(a.event('newKind', 'Новое событие', { step: 3, extra: { a: 1, b: [true, null] }, note: 'x' }))
    expect((await eventRows(db()))[0]).toMatchObject({ kind: 'newKind', data: { step: 3, extra: { a: 1, b: [true, null] }, note: 'x' } })
    expect(seen.find(m => m.type === 'event')).toMatchObject({ data: { kind: 'newKind', extra: { a: 1, b: [true, null] }, note: 'x' } })
    await a.waitAck(a.event('big', 'Большое', { blob: 'x'.repeat(70 * 1024) }))
    expect(await eventRows(db())).toHaveLength(1)
  })

  // ── 8. гонка первых hello ──────────────────────────────────────────────────

  it('несколько первых hello одной пивоварни одновременно: без 1011, пивоварня и оборудование — одни', async () => {
    const s = await server()
    const { token } = await newAgent(db())
    const many = Array.from({ length: 5 }, () => agent(s.agentUrl, token))
    const welcomes = await Promise.all(many.map(a => a.connect()))
    expect(new Set(welcomes.map(w => w.deviceId)).size).toBe(1)
    expect(await deviceRows(db())).toHaveLength(1)
    expect(await equipmentRows(db())).toHaveLength(1)
    const codes = await Promise.all(many.slice(0, -1).map(async a => (await Promise.race([a.closed, new Promise(r => setTimeout(r, 2000))])) as { code: number } | undefined))
    for (const c of codes) expect([undefined, 1000]).toContain(c?.code)
  })

  // ── вход по токену, выданному Python-сервисом ─────────────────────────────

  it('токен, выданный Python-сервисом (в базе — его SHA-256 hex), проходит вход по WebSocket', async () => {
    const s = await server()
    const userId = await newUser(db())
    // пара посчитана Python: hashlib.sha256(token.encode()).hexdigest(), как agents.token_hash в service/app/brewery
    const token = 'python-issued-token-0123456789abcdefghijklmnop'
    await db().insert(agents).values({
      userId, name: 'Из старой базы', tokenHash: '6e7e19970216223c5befd8aae696dc4f15557becc4fb68f47b1fc5f32f6c28d8',
    })
    const a = agent(s.agentUrl, token)
    const welcome = await a.connect()
    expect((await db().select().from(devices))[0]?.id).toBe(welcome.deviceId)
  })

  // ── 9. обвязка Python-агента ───────────────────────────────────────────────

  it('Python-агент не поднялся (нет интерпретатора, вышел, завис) — ошибка в срок, процесс и каталог убраны', async () => {
    const before = new Set(readdirSync(tmpdir()).filter(n => n.startsWith('hoplab-agent-')))
    await expect(PythonAgent.start('ws://127.0.0.1:1', 't', { python: '/нет/такого/python' })).rejects.toThrow()
    await expect(PythonAgent.start('ws://127.0.0.1:1', 't', { python: '/bin/false' })).rejects.toThrow('агент вышел')
    const dir = mkdtempSync(join(tmpdir(), 'hoplab-hang-'))
    const hang = join(dir, 'hang.js')
    writeFileSync(hang, 'setInterval(() => {}, 1000)\n')
    try {
      const started = Date.now()
      await expect(PythonAgent.start('ws://127.0.0.1:1', 't', { python: process.execPath, script: hang, readyTimeoutMs: 300 }))
        .rejects.toThrow('не поднялся за срок')
      expect(Date.now() - started).toBeLessThan(3000)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    const after = readdirSync(tmpdir()).filter(n => n.startsWith('hoplab-agent-') && !before.has(n))
    expect(after.filter(n => existsSync(join(tmpdir(), n)))).toEqual([])
  })
})
