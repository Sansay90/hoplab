// Хаб агентов — сквозные тесты: настоящий сервис на порту, настоящий Postgres, агент — быстрый TS-клиент протокола
// (support/agent.ts). Смысл — service/tests/test_brewery.py и test_resume.py (транспорт; партии — при достройке шага 6).
import { eq } from 'drizzle-orm'
import { afterEach, expect, it } from 'vitest'
import { createHub, DEFAULT_LIMITS, limitsOf, NO_BREWS, runCommand } from '../src/brewery'
import type { BrewJournal, HubMessage } from '../src/brewery'
import { brews, devices, equipment } from '../src/db/schema'
import { AppError, Lost, Offline } from '../src/errors'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { eventually, LIMITS, rejection, TestAgent, waitFor } from './support/agent'
import type { AgentOptions } from './support/agent'
import { agentRow, deviceRows, equipmentRows, eventRows, newAgent, readingRows, temps } from './support/data'
import { Proxy } from './support/proxy'
import { TestServer } from './support/server'
import type { HubOptions } from '../src/brewery'

describeDb('хаб агентов (TS-агент)', () => {
  const db = useTestDb()
  const servers: TestServer[] = []
  const clients: TestAgent[] = []
  const proxies: Proxy[] = []

  afterEach(async () => {
    for (const a of clients.splice(0)) a.terminate()
    for (const p of proxies.splice(0)) await p.stop()
    for (const s of servers.splice(0)) await s.stop()
  })

  async function server(options: Omit<HubOptions, 'db'> = {}) {
    const s = await new TestServer(testDatabaseUrl() ?? '', options).start()
    servers.push(s)
    return s
  }

  function agent(url: string, token: string, options?: AgentOptions) {
    const a = new TestAgent(url, token, options)
    clients.push(a)
    return a
  }

  /** Сервис и агент на связи; вернуть их и владельца. */
  async function online(options: Omit<HubOptions, 'db'> = {}) {
    const s = await server(options)
    const { userId, token } = await newAgent(db())
    const a = agent(s.agentUrl, token)
    await a.connect()
    a.state()
    await waitFor(() => s.hub.snapshot(a.deviceId).online, 5000, 'в сети')
    return { s, a, userId, token, deviceId: a.deviceId! }
  }

  // ── вход ──────────────────────────────────────────────────────────────────

  it('неверный токен или без токена — 403 ещё до upgrade', async () => {
    const s = await server()
    await newAgent(db())
    expect(await rejection(s.agentUrl, 'nope')).toBe(403)
    expect(await rejection(s.agentUrl)).toBe(403)
    expect(await rejection(s.agentUrl, '')).toBe(403)
  })

  it('hello → welcome: пивоварня заведена агентом, стала основным оборудованием; время связи записано', async () => {
    const s = await server()
    const { userId, token } = await newAgent(db())
    const a = agent(s.agentUrl, token)
    const welcome = await a.connect()
    const [d] = await deviceRows(db())
    expect(welcome.deviceId).toBe(d?.id)
    expect(d).toMatchObject({ userId, tuyaId: 'fake-easybrew', name: 'Имитация', model: '14', limits: LIMITS })
    expect(d?.agentId).toBe((await agentRow(db(), userId))?.id)
    const [e] = await equipmentRows(db())
    expect(e).toMatchObject({ userId, deviceId: d?.id, kind: 'easybrew', name: 'Имитация', main: true, efficiency: 75, evaporation: 3 })
    await eventually(async () => (await agentRow(db(), userId))?.lastSeenAt, 5000, 'время связи агента')
    expect(s.hub.owner(welcome.deviceId)).toBe(userId)

    await a.close()
    const again = agent(s.agentUrl, token)
    expect((await again.connect({ model: null, limits: null })).deviceId).toBe(d?.id)   // та же пивоварня
    expect(await equipmentRows(db())).toHaveLength(1)
    expect((await deviceRows(db()))[0]).toMatchObject({ model: '14', limits: LIMITS })  // пустые не затирают
  })

  it('заранее добавленное «Easy Brew» без пивоварни получает её; при основном — новое не основное', async () => {
    const s = await server()
    const { userId, token } = await newAgent(db())
    const [prepared] = await db().insert(equipment).values({ userId, name: 'Мой Easy Brew', kind: 'easybrew', main: false })
      .returning({ id: equipment.id })
    const a = await agent(s.agentUrl, token).connect()
    expect(await equipmentRows(db())).toMatchObject([{ id: prepared?.id, deviceId: a.deviceId, main: false }])

    const other = await newAgent(db(), 'other@test.local')
    await db().insert(equipment).values({ userId: other.userId, name: 'Кастрюля', kind: 'manual', main: true })
    await agent(s.agentUrl, other.token, { tuyaId: 'other-brewery', name: '' }).connect()
    const [mine] = (await equipmentRows(db())).filter(e => e.userId === other.userId && e.kind === 'easybrew')
    expect(mine).toMatchObject({ main: false, name: 'Пивоварня' })
  })

  it('hello не пришёл за срок — соединение закрыто (1008); первым не hello — тоже', async () => {
    const s = await server({ helloTimeoutMs: 200 })
    const { token } = await newAgent(db())
    const silent = agent(s.agentUrl, token)
    await silent.open()
    expect((await silent.closed)?.code).toBe(1008)

    const wrong = agent(s.agentUrl, token)
    await wrong.open()
    wrong.send({ type: 'state', data: {} })
    expect((await wrong.closed)?.code).toBe(1008)
    expect(await deviceRows(db())).toEqual([])
  })

  it('чужую пивоварню не привязать (1008), хозяйская остаётся на связи', async () => {
    const { s, deviceId } = await online()
    const other = await newAgent(db(), 'other@test.local')
    const stranger = agent(s.agentUrl, other.token)
    await stranger.open()
    stranger.send({ type: 'hello', session: 's', device: { tuyaId: 'fake-easybrew' } })
    expect((await stranger.closed)?.code).toBe(1008)
    expect(s.hub.snapshot(deviceId).online).toBe(true)
  })

  // ── записи и ack ───────────────────────────────────────────────────────────

  it('показания пишутся пачкой одним insert; ack — когда в базе всё до этого номера', async () => {
    const { a, deviceId } = await online({ readingFlushMs: 300 })
    const at = 1_700_000_000.123
    a.reading(25, { at, target: 63.5, step: 2, status: 'running' })
    a.reading(26)
    const last = a.reading(27)
    await new Promise(r => setTimeout(r, 100))
    expect(a.acked).toBe(0)                                   // пачка ещё копится
    await a.waitAck(last)
    expect(await temps(db())).toEqual([25, 26, 27])           // ack пришёл — значит, уже в базе
    expect(a.received.filter(m => m.type === 'ack')).toEqual([{ type: 'ack', seq: last }])  // одна пачка — один ack
    const [first] = await readingRows(db())
    expect(first).toMatchObject({ deviceId, brewId: null, temp: 25, target: 63.5, step: 2, status: 'running' })
    expect(first?.at.getTime()).toBe(1_700_000_000_123)
    expect(a.buffer).toEqual([])
  })

  it('событие между показаниями: пишется после первого, ack(seq) — только когда в базе всё ≤ seq; остановка дописывает пачку и закрывает 1001', async () => {
    const { s, a } = await online({ readingFlushMs: 60_000 })
    a.reading(30)
    const ev = a.event('alert', 'Засыпьте солод', { alert: 'malt' })
    const tail = a.reading(31)
    await a.waitAck(ev)
    expect(await temps(db())).toEqual([30])                   // пачка до события сброшена перед ним
    expect((await eventRows(db())).map(e => e.kind)).toEqual(['alert'])
    expect(a.acked).toBe(ev)                                  // показание после события ещё не в базе — без ack
    await s.stop()                                            // app.close(): очередь дописана, ack ушёл, потом 1001
    expect((await a.closed)?.code).toBe(1001)
    expect(a.acked).toBe(tail)
    expect(await temps(db())).toEqual([30, 31])
  })

  it('повтор после переподключения не пишется второй раз и подтверждается', async () => {
    const { s, a, token } = await online()
    a.reading(10)
    a.reading(11)
    await a.waitAck(2)
    a.terminate()
    const same = agent(s.agentUrl, token, { session: a.session })
    await same.connect()
    same.send({ type: 'reading', seq: 1, at: 1, temp: 10 })
    same.send({ type: 'reading', seq: 2, at: 1, temp: 11 })
    same.send({ type: 'reading', seq: 3, at: 1, temp: 12 })
    await same.waitAck(3)
    expect(same.received.filter(m => m.type === 'ack').map(m => m.type === 'ack' && m.seq)).toContain(2)
    expect(await temps(db())).toEqual([10, 11, 12])
  })

  it('зависший сервис (TCP-прокси): событие между показаниями, обрыв — ничего не потеряно и не задвоено', async () => {
    const s = await server()
    const proxy = await new Proxy(s.port).start()
    proxies.push(proxy)
    const { token } = await newAgent(db())
    const a = agent(`ws://127.0.0.1:${proxy.port}/api/agent`, token)
    await a.connect()
    await a.waitAck(a.reading(44))
    proxy.frozen = true                                       // сервис «завис»: принимает и молчит
    a.reading(45)
    a.event('step', 'Шаг 2: Пауза', { step: 2 })
    const last = a.reading(46)
    await new Promise(r => setTimeout(r, 150))
    proxy.drop()
    proxy.frozen = false
    await a.closed
    await a.connect()                                         // переподключение: неподтверждённое — заново
    await a.waitAck(last)
    expect(await temps(db())).toEqual([44, 45, 46])
    expect((await eventRows(db())).map(e => e.data)).toEqual([{ step: 2 }])
  })

  it('перезапуск агента: новый запуск — номера с начала, записи пишутся', async () => {
    const { a } = await online()
    a.reading(20)
    await a.waitAck(a.reading(21))
    a.terminate()
    await a.closed
    a.restart()
    await a.connect()
    await a.waitAck(a.reading(22))                            // seq 1 нового запуска — не повтор
    expect(await temps(db())).toEqual([20, 21, 22])
  })

  it('перезапуск сервиса посреди связи: записи, сделанные без него, доходят; владелец — после переподключения', async () => {
    const { s, a, userId, deviceId } = await online()
    await a.waitAck(a.reading(40))
    await s.stop()
    await a.closed
    a.reading(41)
    a.event('alert', 'Конец затирания', { alert: 'mashEnd' })
    await s.start()                                           // тот же порт, чистая память
    expect(s.hub.owner(deviceId)).toBeUndefined()
    expect(s.hub.snapshot(deviceId).online).toBe(false)
    await a.connect()
    await a.waitAck(a.seq)
    expect(await temps(db())).toEqual([40, 41])
    expect((await eventRows(db())).map(e => e.data)).toEqual([{ alert: 'mashEnd' }])
    expect(s.hub.owner(deviceId)).toBe(userId)
  })

  it('сбой записи в базу: ack не уходит, соединение закрыто (1011), после переподключения запись доходит', async () => {
    const failing = { fail: true }
    const journal: BrewJournal = {
      ...NO_BREWS,
      brewOf: async () => {
        if (failing.fail) throw new Error('база недоступна')
        return null
      },
    }
    const { a } = await online({ brews: journal })
    const seq = a.reading(50, { brewId: 'b1' })
    a.reading(51)
    expect((await a.closed)?.code).toBe(1011)
    expect(a.acked).toBe(0)
    expect(await temps(db())).toEqual([])
    failing.fail = false
    await a.connect()
    await a.waitAck(seq + 1)
    expect(await temps(db())).toEqual([50, 51])
  })

  it('сломанные записи подтверждаются и не пишутся: не по схеме, неизвестный вид', async () => {
    const { a } = await online()
    a.record({ type: 'event', data: { kind: 'step' } })        // без text и at
    a.record({ type: 'reading', at: 1 })                       // без temp
    a.record({ type: 'somethingNew', value: 1 })
    await a.waitAck(a.reading(60))
    expect(await temps(db())).toEqual([60])
    expect(await eventRows(db())).toEqual([])
  })

  // ── состояние, события, подписка ───────────────────────────────────────────

  it('состояние: снимок и подписчики; отключение — «не в сети»; без пивоварни — пустой снимок', async () => {
    const s = await server()
    const seen: [string, HubMessage][] = []
    s.hub.subscribe((id, msg) => seen.push([id, msg]))
    s.hub.subscribe(() => {
      throw new Error('сломанный подписчик')                // не мешает остальным
    })
    expect(s.hub.snapshot(null)).toMatchObject({ online: false, temp: null, step: 0 })
    const { token } = await newAgent(db())
    const a = agent(s.agentUrl, token)
    await a.connect()
    a.state({ temp: 55.5, status: 2 })
    await waitFor(() => s.hub.snapshot(a.deviceId).temp === 55.5)
    expect(s.hub.snapshot(a.deviceId)).toMatchObject({ online: true, status: 2 })
    a.send({ type: 'state', data: { online: true } })          // не по схеме — не принимается
    a.state({ temp: 56 })
    await waitFor(() => s.hub.snapshot(a.deviceId).temp === 56)
    expect(seen.filter(([, m]) => m.type === 'state').map(([id, m]) => [id, m.type === 'state' && m.data.temp]))
      .toEqual([[a.deviceId, 55.5], [a.deviceId, 56]])
    await a.close()
    await waitFor(() => !s.hub.online(a.deviceId!))
    expect(s.hub.snapshot(a.deviceId)).toMatchObject({ online: false, temp: 56 })
    expect(seen.at(-1)?.[1]).toMatchObject({ type: 'state', data: { online: false } })
  })

  it('события: data — по схеме протокола, подписчикам — после записи', async () => {
    const { s, a, deviceId } = await online()
    const seen: HubMessage[] = []
    s.hub.subscribe((_id, msg) => seen.push(msg))
    const addition = { minutes: 2, items: [{ minutes: 2, kind: 'hop', name: 'Тест-хмель А', amount: 10, unit: 'g' }], label: 'Тест-хмель А 10 г' }
    await a.waitAck(a.event('addition', 'Закладка за 2 мин: Тест-хмель А 10 г', { addition }))
    await a.waitAck(a.event('end', 'Программа завершена'))
    const rows = await eventRows(db())
    expect(rows.map(r => [r.kind, r.deviceId, r.brewId])).toEqual([['addition', deviceId, null], ['end', deviceId, null]])
    expect(rows[0]?.data).toEqual({ addition: { ...addition, items: [{ ...addition.items[0], whirlpool: null }] } })
    expect(rows[1]?.data).toBeNull()
    expect(seen.filter(m => m.type === 'event')).toMatchObject([
      { type: 'event', brewing: false, data: { kind: 'addition' } }, { type: 'event', brewing: false, data: { kind: 'end' } },
    ])
  })

  it('device: модель и ограничения обновляются, пустые не затирают; ограничения — по умолчанию без пивоварни', async () => {
    const { a, deviceId } = await online()
    expect(await limitsOf({ db: db() }, null)).toEqual(DEFAULT_LIMITS)
    expect(await limitsOf({ db: db() }, deviceId)).toEqual(LIMITS)
    await a.waitAck(a.record({ type: 'device', model: '15', limits: null }))
    expect((await deviceRows(db()))[0]).toMatchObject({ model: '15', limits: LIMITS })
    await a.waitAck(a.record({ type: 'device', model: null, limits: { ...LIMITS, maxWatts: 3000 } }))
    expect((await deviceRows(db()))[0]).toMatchObject({ model: '15', limits: { ...LIMITS, maxWatts: 3000 } })
    await db().update(devices).set({ limits: { broken: true } }).where(eq(devices.id, deviceId))
    expect(await limitsOf({ db: db() }, deviceId)).toEqual(DEFAULT_LIMITS)
  })

  // ── соединения и команды ───────────────────────────────────────────────────

  it('второе соединение того же агента: старое закрыто, его ожидающая команда — Lost; команды идут по новому', async () => {
    const { s, a, token, userId, deviceId } = await online()
    a.onCommand = () => undefined                             // старое соединение «зависло»
    const waiting = s.hub.command(deviceId, 'pump', { on: true })
    await a.next('command')
    const b = agent(s.agentUrl, token, { session: a.session })
    await b.connect()
    expect((await a.closed)?.code).toBe(1000)
    await expect(waiting).rejects.toBeInstanceOf(Lost)
    expect(s.hub.owner(deviceId)).toBe(userId)
    expect(await runCommand(s.hub, deviceId, 'flow', { level: 2 })).toEqual({ ok: true })
    expect(await b.next('command')).toMatchObject({ name: 'flow', args: { level: 2 } })
    expect(s.hub.online(deviceId)).toBe(true)
  })

  it('команды: без связи — 503, ответы агента — их статус и текст, не ответил — 504, обрыв — Lost', async () => {
    const s = await server()
    await expect(runCommand(s.hub, null, 'pump', { on: false })).rejects.toMatchObject({ status: 503, detail: 'пивоварня не в сети' })
    const { token } = await newAgent(db())
    const a = agent(s.agentUrl, token)
    await a.connect()
    const id = a.deviceId!
    await expect(runCommand(s.hub, 'нет-такой', 'pump', { on: false })).rejects.toBeInstanceOf(Offline)

    expect(await runCommand(s.hub, id, 'manual', { setpoint: 65, minutes: 30, watts: 1500 })).toEqual({ ok: true })
    expect(await a.next('command')).toMatchObject({ type: 'command', id: 1, name: 'manual', args: { setpoint: 65, minutes: 30, watts: 1500 } })

    a.onCommand = () => ({ ok: false, status: 404, error: 'не найдено: 7' })
    await expect(runCommand(s.hub, id, 'ackAddition', { minutes: 7 }, { notFound: 'такой закладки не ждём' }))
      .rejects.toMatchObject({ status: 404, detail: 'такой закладки не ждём' })
    a.onCommand = () => ({ ok: false, status: 400, error: 'уставка вне пределов' })
    await expect(runCommand(s.hub, id, 'manual', { setpoint: 10, minutes: 5, watts: 1000 }))
      .rejects.toMatchObject({ status: 400, detail: 'уставка вне пределов' })
    a.onCommand = () => ({ ok: false })
    await expect(runCommand(s.hub, id, 'confirmAlert', {})).rejects.toMatchObject({ status: 502, detail: 'пивоварня не подтвердила команду' })

    a.onCommand = () => undefined
    const late = runCommand(s.hub, id, 'pump', { on: true }, { timeoutMs: 150 })
    await expect(late).rejects.toBeInstanceOf(AppError)
    await expect(late).rejects.toMatchObject({ status: 504, detail: 'пивоварня не ответила' })

    const lost = runCommand(s.hub, id, 'power', { on: true })
    await waitFor(() => a.received.filter(m => m.type === 'command').length === 6)
    a.terminate()
    await expect(lost).rejects.toMatchObject({ status: 503, detail: 'связь с пивоварней прервалась — команда могла выполниться, проверьте её состояние' })
    await waitFor(() => !s.hub.online(id))
    await expect(runCommand(s.hub, id, 'pump', { on: false })).rejects.toBeInstanceOf(Offline)
  })

  it('владелец пивоварни пуст, пока её агент не подключился после запуска сервиса', async () => {
    const { s, a, userId, deviceId } = await online()
    expect(s.hub.owner(deviceId)).toBe(userId)
    await a.close()
    expect(s.hub.owner(deviceId)).toBe(userId)                // отключился — владелец известен
    await s.restart()
    expect(s.hub.owner(deviceId)).toBeUndefined()             // пивоварня в базе есть, но агент ещё не подключался
    await a.connect()
    expect(s.hub.owner(deviceId)).toBe(userId)
  })

  // ── шов партий ─────────────────────────────────────────────────────────────

  it('шов партий: hello закрывает варки кроме keep; id варки → партия в той же транзакции; изменения — подписчикам', async () => {
    const calls: [string, unknown][] = []
    const brew = { id: '' }
    const journal: BrewJournal = {
      closeUnknown: async (_tx, device, keep) => {
        calls.push(['closeUnknown', [...keep].sort()])
        return [{ userId: device.userId, brewId: 'закрытая' }]
      },
      brewOf: async (_tx, _device, id) => (id === 'agent-brew' ? brew.id : null),
      started: async (_tx, device, msg) => {
        calls.push(['started', msg])
        return [{ userId: device.userId, brewId: msg.id }]
      },
      updated: async (_tx, _device, msg) => {
        calls.push(['updated', msg.energyWh])
        return []
      },
      finished: async (_tx, _device, msg) => {
        calls.push(['finished', msg.status])
        return []
      },
      eventWritten: async (_tx, device, brewId, event) => {
        calls.push(['eventWritten', [brewId, event.kind]])
        if (event.kind === 'error') throw Object.assign(new Error('нарушено ограничение'), { code: '23505' })
        return [{ userId: device.userId, brewId }]
      },
    }
    const s = await server({ brews: journal })
    const seen: HubMessage[] = []
    s.hub.subscribe((_id, msg) => seen.push(msg))
    const { userId, token } = await newAgent(db())
    brew.id = (await db().insert(brews).values({ userId, name: 'Партия' }).returning({ id: brews.id }))[0]!.id
    const a = agent(s.agentUrl, token)
    await a.connect({ brewId: 'agent-brew', brews: ['other', 'agent-brew'] })
    a.record({ type: 'brewStarted', id: 'agent-brew', at: 1, name: 'Варка', recipeId: null, recipe: { steps: [] } })
    a.reading(63, { brewId: 'agent-brew' })
    a.reading(64, { brewId: 'чужая' })
    a.event('step', 'Шаг 1', { step: 1 }, 'agent-brew')
    a.event('error', 'Код ошибки 3', {}, 'agent-brew')        // откат вместе с событием, но подтверждено
    a.record({ type: 'brewUpdated', id: 'agent-brew', energyWh: 120.5 })
    await a.waitAck(a.record({ type: 'brewFinished', id: 'agent-brew', at: 2, status: 'finished', energyWh: 300 }))

    expect(calls).toEqual([
      ['closeUnknown', ['agent-brew', 'other']],
      ['started', { type: 'brewStarted', seq: 1, id: 'agent-brew', at: 1, name: 'Варка', recipeId: null, recipe: { steps: [] } }],
      ['eventWritten', [brew.id, 'step']],
      ['eventWritten', [brew.id, 'error']],
      ['updated', 120.5],
      ['finished', 'finished'],
    ])
    expect((await readingRows(db())).map(r => [r.temp, r.brewId])).toEqual([[63, brew.id], [64, null]])
    expect((await eventRows(db())).map(r => [r.kind, r.brewId])).toEqual([['step', brew.id]])
    expect(seen.filter(m => m.type !== 'state')).toEqual([
      { type: 'brew', userId, data: { id: 'закрытая' } },
      { type: 'brew', userId, data: { id: 'agent-brew' } },
      { type: 'event', brewing: true, data: { kind: 'step', text: 'Шаг 1', at: expect.any(Number), step: 1 } },
      { type: 'brew', userId, data: { id: brew.id } },
    ])
  })
})

// без базы хаб собирается, но без агентов: снимок «не в сети», команды — Offline
it('хаб без агентов: снимок «не в сети», команда — Offline', async () => {
  const hub = createHub({ db: undefined as never })
  expect(hub.snapshot('x')).toMatchObject({ online: false })
  expect(hub.owner('x')).toBeUndefined()
  await expect(hub.command('x', 'pump', { on: true })).rejects.toBeInstanceOf(Offline)
  await hub.close()
  expect(hub.closing).toBe(true)
})
