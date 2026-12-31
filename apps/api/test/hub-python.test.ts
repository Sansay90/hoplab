// Хаб на Node ↔ настоящий агент на Python (agent/agent: Controller и Link, пивоварня — имитация FakeBrewery):
// дымовые тесты совместимости протокола. Без venv агента (agent/.venv) — пропускаются (global-setup.ts говорит об
// этом в журнале); в CI venv есть.
import { afterEach, describe, expect, it } from 'vitest'
import { runCommand } from '../src/brewery'
import { testDatabaseUrl, useTestDb } from './db'
import { eventually, waitFor } from './support/agent'
import { deviceRows, eventRows, newAgent, temps } from './support/data'
import { Proxy } from './support/proxy'
import { hasPythonAgent, IDLE, PythonAgent } from './support/python-agent'
import { TestServer } from './support/server'

describe.skipIf(testDatabaseUrl() === undefined || !hasPythonAgent)('хаб ↔ Python-агент (дымовые)', () => {
  const db = useTestDb()
  const cleanup: (() => Promise<unknown>)[] = []

  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn()
  })

  async function setup(via?: (port: number) => Promise<string>) {
    const s = await new TestServer(testDatabaseUrl() ?? '').start()
    cleanup.push(() => s.stop())
    const { userId, token } = await newAgent(db())
    const url = via ? await via(s.port) : s.agentUrl
    const agent = await PythonAgent.start(url, token)
    cleanup.push(() => agent.stop())
    await agent.online()
    await agent.push(IDLE)
    const deviceId = await eventually(async () => (await deviceRows(db()))[0]?.id, 10_000, 'пивоварня заведена')
    await waitFor(() => s.hub.snapshot(deviceId).online && s.hub.snapshot(deviceId).temp === 20, 10_000, 'состояние «в сети»')
    return { s, agent, userId, deviceId }
  }

  it('подключился: hello/welcome, пивоварня заведена с моделью и ограничениями, снимок проходит схему', async () => {
    const { s, userId, deviceId } = await setup()
    expect(s.hub.owner(deviceId)).toBe(userId)
    expect((await deviceRows(db()))[0]).toMatchObject({ tuyaId: 'fake-easybrew', name: 'Имитация', model: '14' })
    expect((await deviceRows(db()))[0]?.limits).toMatchObject({ maxSteps: 9, maxWatts: 2500, wattsStep: 100 })
    expect(s.hub.snapshot(deviceId)).toMatchObject({ online: true, power: false, status: 'idle', settings: { model: '14' } })
  })

  it('показания и события пишутся в базу, ack приходит — у агента не остаётся неподтверждённого', async () => {
    const { agent } = await setup()
    for (const t of [250, 260, 280]) await agent.push({ 10: t })
    await eventually(async () => {
      const all = await temps(db())
      return [20, 25, 26, 28].every(t => all.includes(t))
    }, 10_000, 'показания в базе')
    expect((await eventRows(db())).map(e => e.kind)).toContain('online')
    await eventually(async () => (await agent.buffer()) === 0, 10_000, 'всё подтверждено')
  })

  it('команда доходит до пивоварни и выполняется', async () => {
    const { s, agent, deviceId } = await setup()
    expect(await runCommand(s.hub, deviceId, 'pump', { on: true })).toEqual({ ok: true })
    expect(await agent.writes()).toContainEqual({ 108: true })
    await expect(runCommand(s.hub, deviceId, 'flow', { level: 11 })).rejects.toMatchObject({ status: 400, detail: 'поток 0…10' })
  })

  it('зависший сервис (TCP-прокси): записи не теряются', async () => {
    const proxy = { p: undefined as Proxy | undefined }
    const { agent } = await setup(async (port) => {
      proxy.p = await new Proxy(port).start()
      cleanup.push(() => proxy.p!.stop())
      return `ws://127.0.0.1:${proxy.p.port}/api/agent`
    })
    proxy.p!.frozen = true                                    // сервис «завис»: принимает и молчит
    for (const t of [440, 450]) await agent.push({ 10: t })
    await agent.push({ 143: 2 })                              // событие между показаниями
    await agent.push({ 10: 460 })
    proxy.p!.drop()
    proxy.p!.frozen = false
    await eventually(async () => {
      const all = await temps(db())
      return [44, 45, 46].every(t => all.includes(t))
    }, 15_000, 'показания после обрыва')
    expect((await eventRows(db())).filter(e => e.kind === 'alert').map(e => e.data)).toEqual([{ alert: 'mashEnd' }])
    await eventually(async () => (await agent.buffer()) === 0, 10_000, 'всё подтверждено')
  })

  it('перезапуск сервиса: записанное агентом без связи доходит', async () => {
    const { s, agent, userId, deviceId } = await setup()
    await s.stop()
    for (const t of [410, 420, 430]) await agent.push({ 10: t })
    await agent.push({ 143: 2 })                              // «конец затирания», пока сервиса нет
    await s.start()
    await eventually(async () => {
      const all = await temps(db())
      return [41, 42, 43].every(t => all.includes(t))
    }, 15_000, 'показания после перезапуска')
    // событие идёт следующей записью после пачки показаний — своей транзакцией, чуть позже
    await eventually(async () => (await eventRows(db())).some(e => e.kind === 'alert'), 10_000, 'событие после перезапуска')
    await waitFor(() => s.hub.owner(deviceId) === userId && s.hub.snapshot(deviceId).online, 10_000, 'снова на связи')
  })
})
