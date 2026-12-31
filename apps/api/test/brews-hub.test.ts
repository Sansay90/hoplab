// Партии сквозь хаб: настоящий сервис на порту, агент (быстрый TS-агент по протоколу или настоящий Python-агент с
// имитацией пивоварни) и журнал варок по HTTP (service/tests/test_brewery.py: test_readings_after_program,
// test_batch_brewed_on_the_brewery, test_brew, test_brews_of_published_recipe_counted_for_all; test_resume.py:
// test_agent_restart_mid_brew, test_brew_finished_while_service_down). Маршрутов управления пивоварней и /upload ещё
// нет (следующий этап): программу в Python-агента загружают и запускают командами хаба (runCommand), TS-агент сам
// присылает то, что прислал бы агент после «Загрузить» и «Старт».
import { additionSlots, deviceTimers, programOf, recipeSchema } from '@hoplab/core'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { createAgent, runCommand } from '../src/brewery'
import { brews, readings } from '../src/db/schema'
import { testDatabaseUrl, useTestDb } from './db'
import { createClient } from './helpers'
import type { Client, TestApp } from './helpers'
import { shortRecipe } from './recipe'
import { eventually, TestAgent, waitFor } from './support/agent'
import { hasPythonAgent, IDLE, PythonAgent } from './support/python-agent'
import { TestServer } from './support/server'

const now = () => Date.now() / 1000
const date = (seconds: number) => new Date(Math.round(seconds * 1000))

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
async function ok(c: Client, method: Method, url: string, body?: unknown) {
  const res = await c.request(method, url, body)
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(200)
  return res.body
}

/** Программа партии для пивоварни, как build_program у Python (шагу без мощности — потолок модели, 2500 W). */
function programOfBatch(rid: string, bid: string, doc: unknown) {
  const r = recipeSchema.parse(doc)
  return {
    recipeId: rid, brewId: bid, name: r.name,
    steps: programOf(r, 100).map(s => ({ name: s.name, temp: s.temp, minutes: s.minutes, watts: s.watts ?? 2500, boil: s.boil })),
    timers: deviceTimers(r), slots: additionSlots(r),
  }
}

describe.skipIf(testDatabaseUrl() === undefined)('партии сквозь хаб', () => {
  const db = useTestDb()
  const cleanup: (() => Promise<unknown> | unknown)[] = []

  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn()
  })

  /** Сервис, пивовар (вход по HTTP) и токен его агента. */
  async function service() {
    const s = await new TestServer(testDatabaseUrl() ?? '').start()
    cleanup.push(() => s.stop())
    const client = () => createClient(s.app as unknown as TestApp)
    const brewer = client()
    const me = (await brewer.signup('brewer@test.local', 'password123', 'brewer')).body.id as string
    const token = await createAgent({ db: db() }, me, 'Тест')
    return { s, brewer, me, token, client }
  }

  /** TS-агент на связи: пивоварня заведена и стала оборудованием («Имитация», основное). */
  async function tsOnline() {
    const ctx = await service()
    const agent = new TestAgent(ctx.s.agentUrl, ctx.token)
    cleanup.push(() => agent.close())
    await agent.connect()
    agent.state()
    const deviceId = agent.deviceId!
    await waitFor(() => ctx.s.hub.snapshot(deviceId).online, 5000, 'в сети')
    return { ...ctx, agent, deviceId }
  }

  /** Что агент присылает, когда пошла программа партии bid (первый запуск — варка с id партии). */
  function programStarted(agent: TestAgent, rid: string, bid: string, doc: unknown) {
    const program = programOfBatch(rid, bid, doc)
    return agent.record({
      type: 'brewStarted', id: bid, at: now(), name: program.name, recipeId: rid,
      recipe: { name: program.name, id: rid, brewId: bid, steps: program.steps.map(s => ({ ...s, additions: [] })) },
    })
  }

  it('график партии: пока идёт день — и показания её пивоварни вне программы; после конца дня и чужой варки — нет', async () => {
    const { brewer, agent, deviceId, me } = await tsOnline()
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const batch = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    expect(batch.equipment.name).toBe('Имитация')                                                // основное — пивоварня
    const start = batch.startedAt - 600                                                          // начата 10 мин назад
    await db().update(brews).set({ startedAt: date(start) }).where(eq(brews.id, batch.id))
    const [other] = await db().insert(brews).values({ userId: me, source: 'device', deviceId, name: 'Другая', startedAt: date(start) }).returning()
    for (const [dt, temp, brew] of [[-60, 15, null], [60, 63, null], [120, 40, null], [90, 70, other!.id]] as const) {
      await db().insert(readings).values({ deviceId, brewId: brew, at: date(start + dt), temp })
    }
    const mine = new Set([15, 63, 40, 70, 12])
    const shown = async () => (await ok(brewer, 'GET', `/brews/${batch.id}/readings`)).map((p: number[]) => p[1]).filter((t: number) => mine.has(t))
    expect(await shown()).toEqual([63, 40])
    const pitch = batch.brewDay.find((s: { kind: string }) => s.kind === 'pitch').index
    await ok(brewer, 'POST', `/brews/${batch.id}/entries`, { kind: 'step', value: pitch, at: start + 150 })
    expect(await shown()).toEqual([63, 40])                                                      // сусло в ферментере — котёл не её
    await db().insert(readings).values({ deviceId, at: date(start + 200), temp: 15 })            // вода с теста
    expect(await shown()).toEqual([63, 40])
    await ok(brewer, 'POST', `/brews/${batch.id}/finish`)
    await db().insert(readings).values({ deviceId, at: date(now() + 30), temp: 12 })
    expect(await shown()).toEqual([63, 40])
    expect(agent.deviceId).toBe(deviceId)
  })

  it('«Сварить» на подключённой пивоварне: запущенная программа идёт варкой в партию, второй варки нет', async () => {
    const { brewer, agent } = await tsOnline()
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const batch = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    expect(batch).toMatchObject({ status: 'running', manual: true, equipment: { name: 'Имитация' } })
    await agent.waitAck(programStarted(agent, rid, batch.id, shortRecipe))
    agent.reading(25, { brewId: batch.id, status: 'running', step: 1 })
    agent.event('step', 'Шаг 1', { step: 1 }, batch.id)
    await agent.waitAck(agent.record({ type: 'brewFinished', id: batch.id, status: 'stopped', at: now(), energyWh: 10 }))   // выключили
    const done = await ok(brewer, 'GET', `/brews/${batch.id}`)
    expect(done).toMatchObject({ status: 'stopped', manual: false, recipe: { id: rid }, snapshot: { name: shortRecipe.name } })
    expect(done.brewDay.find((s: { kind: string }) => s.kind === 'mash_in').measures).toEqual([])   // температуру пишет она
    expect((await ok(brewer, 'GET', '/brews')).map((b: { id: string }) => b.id)).toEqual([batch.id])
    // выключение — не конец партии: день идёт с того шага, где пивоварня остановилась
    expect(done.phase).toBe('brewday')
    expect(done.brewDay[done.currentStep].kind).toBe('heat')
    expect((await ok(brewer, 'POST', `/brews/${batch.id}/finish`)).phase).toBe('fermenting')
  })

  it('полная варка на TS-агенте: события, температура, шаги дня по событиям, итог в журнале', async () => {
    const { brewer, agent } = await tsOnline()
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
    programStarted(agent, rid, bid, shortRecipe)
    for (const t of [25, 26, 28, 30]) agent.reading(t, { brewId: bid, status: 'running', step: 1 })
    agent.event('step', 'Шаг 1', { step: 1 }, bid)
    agent.event('alert', 'Засыпьте солод', { alert: 'malt' }, bid)
    agent.event('alertCleared', 'Подтверждено', {}, bid)
    agent.event('step', 'Шаг 2', { step: 2 }, bid)
    agent.event('step', 'Шаг 3', { step: 3 }, bid)
    agent.event('alert', 'Конец затирания', { alert: 'mashEnd' }, bid)
    agent.event('alertCleared', 'Подтверждено', {}, bid)
    agent.event('step', 'Кипячение', { step: 4 }, bid)
    agent.reading(100, { brewId: bid, status: 'running', step: 4 })
    agent.event('addition', 'Закладка', { addition: { minutes: 2, items: [], label: 'Тест-хмель А 10 г' } }, bid)
    agent.event('added', 'Заложено', { addition: { minutes: 2, items: [], label: 'Тест-хмель А 10 г' } }, bid)
    agent.record({ type: 'brewUpdated', id: bid, energyWh: 321 })
    agent.event('end', 'Программа закончена', {}, bid)
    await agent.waitAck(agent.record({ type: 'brewFinished', id: bid, status: 'finished', at: now(), energyWh: 400 }))

    const [listed] = await ok(brewer, 'GET', '/brews')
    expect(listed).toMatchObject({ id: bid, status: 'finished', recipeId: rid, energyWh: 400 })
    const detail = await ok(brewer, 'GET', `/brews/${bid}`)
    expect(new Set(detail.events.map((e: { kind: string }) => e.kind))).toEqual(new Set(['alert', 'alertCleared', 'step', 'addition', 'added', 'end']))
    expect((await ok(brewer, 'GET', `/brews/${bid}/readings`)).map((p: number[]) => p[1]).slice(0, 4)).toEqual([25, 26, 28, 30])
    // программа закончилась — охлаждение и дрожжи впереди, шаги с временем по событиям пивоварни
    const step = detail.brewDay[detail.currentStep]
    expect(detail.phase).toBe('brewday')
    expect(step.kind).toBe('chill')
    expect(step.at).not.toBeNull()
    expect(detail.brewDay.filter((s: { kind: string }) => ['heat', 'mash_in', 'boil'].includes(s.kind)).every((s: { at: number | null }) => s.at !== null)).toBe(true)
    expect(detail).toMatchObject({ manual: false, plan: null, equipment: { name: 'Имитация' } })   // у рецепта без засыпи плана нет
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'og', value: 1.048 })               // журнал — и у неё
    expect((await ok(brewer, 'GET', '/brews'))[0].og).toBe(1.048)
    expect((await ok(brewer, 'GET', `/brews?recipe=${rid}`))[0].id).toBe(bid)
    expect(await ok(brewer, 'GET', '/brews?recipe=not-an-id')).toEqual([])
  })

  it('чужой опубликованный рецепт сварили на пивоварне — «сколько раз варили» (разлитые) видят все', async () => {
    const { brewer, agent, client, s } = await tsOnline()
    const author = client()
    await author.signup('author@test.local', 'password123', 'author')
    await db().$client.query('update users set email_verified_at = now() where email = \'author@test.local\'')
    const rid = (await ok(author, 'POST', '/recipes', shortRecipe)).id
    await ok(author, 'PUT', `/recipes/${rid}/visibility`, { visibility: 'public' })
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
    await agent.waitAck(programStarted(agent, rid, bid, shortRecipe))
    expect((await ok(brewer, 'GET', '/brews'))[0]).toMatchObject({ id: bid, recipeId: rid, manual: false })
    const guest = client()
    expect((await ok(guest, 'GET', '/recipes'))[0].brewsTotal).toBe(0)                           // сварена — когда разлита
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'package' })
    expect((await ok(guest, 'GET', '/recipes'))[0].brewsTotal).toBe(1)
    expect((await ok(author, 'GET', `/recipes/${rid}`)).meta.brewsTotal).toBe(1)
    expect(s.port).toBeGreaterThan(0)
  })

  describe.skipIf(!hasPythonAgent)('с настоящим Python-агентом', () => {
    /** Python-агент на связи с пивоварней в простое. */
    async function pyOnline(state?: string) {
      const ctx = await service()
      const agent = await PythonAgent.start(ctx.s.agentUrl, ctx.token, state ? { state } : {})
      cleanup.push(() => agent.stop())
      await agent.online()
      await agent.push(IDLE)
      const deviceId = await eventually(async () => (await db().$client.query<{ id: string }>('select id from devices')).rows[0]?.id, 10_000, 'пивоварня')
      await waitFor(() => ctx.s.hub.snapshot(deviceId).online, 10_000, 'в сети')
      return { ...ctx, agent, deviceId }
    }

    /** «Сварить», загрузить программу партии и запустить: варка идёт в партию. */
    async function startBrew(ctx: Awaited<ReturnType<typeof pyOnline>>, doc: object = shortRecipe) {
      const rid = (await ok(ctx.brewer, 'POST', '/recipes', doc)).id
      const bid = (await ok(ctx.brewer, 'POST', '/brews', { recipeId: rid })).id
      await runCommand(ctx.s.hub, ctx.deviceId, 'upload', { program: programOfBatch(rid, bid, doc) })
      await waitFor(() => ctx.s.hub.snapshot(ctx.deviceId).deviceRecipe?.brewId === bid, 10_000, 'программа в пивоварне')
      await runCommand(ctx.s.hub, ctx.deviceId, 'startRecipe', {})
      await ctx.agent.push({ 104: 2, 144: 1, 6: 2, 10: 250 })
      await eventually(async () => {
        const b = (await ctx.brewer.get(`/brews/${bid}`)).body
        return b.status === 'running' && b.manual === false && b
      }, 10_000, 'варка в партии')
      return { rid, bid }
    }

    const temps = async (c: Client, bid: string) => (await ok(c, 'GET', `/brews/${bid}/readings`)).map((p: number[]) => p[1])

    it('полная варка: загрузка, старт, засыпь, закладка, конец — в партии всё по событиям пивоварни', async () => {
      const ctx = await pyOnline()
      const { s, agent, deviceId, brewer } = ctx
      const { rid, bid } = await startBrew(ctx)
      for (const t of [260, 280, 300]) await agent.push({ 10: t })
      await agent.push({ 143: 1 })                                                               // подсказка: засыпь солода
      await waitFor(() => s.hub.snapshot(deviceId).alert === 'malt', 10_000, 'подсказка')
      await runCommand(s.hub, deviceId, 'confirmAlert', {})
      await agent.push({ 144: 4, 6: 3, 10: 1000 })                                               // кипячение, отсчёт пошёл
      await agent.push({ 6: 2 })                                                                 // закладка «за 2 мин»
      await waitFor(() => s.hub.snapshot(deviceId).additionsPending.length > 0, 10_000, 'закладка ждёт')
      await runCommand(s.hub, deviceId, 'ackAddition', { minutes: 2 })
      await agent.push({ 6: 0 })
      await agent.push({ 1: false, 104: 0, 144: 0 })                                             // конец программы
      const detail = await eventually(async () => {
        const b = (await brewer.get(`/brews/${bid}`)).body
        return b.status === 'finished' && b
      }, 15_000, 'варка завершена')
      expect(detail).toMatchObject({ recipeId: rid, manual: false, equipment: { name: 'Имитация' }, recipe: { id: rid, brewId: bid } })
      const kinds = new Set(detail.events.map((e: { kind: string }) => e.kind))
      for (const k of ['alert', 'alertCleared', 'step', 'addition', 'added', 'end']) expect(kinds, k).toContain(k)
      expect((await temps(brewer, bid)).slice(0, 4)).toEqual([25, 26, 28, 30])
      expect(detail.brewDay[detail.currentStep].kind).toBe('chill')
      expect(detail.brewDay.filter((st: { kind: string }) => ['heat', 'mash_in', 'boil'].includes(st.kind)).every((st: { at: number | null }) => st.at !== null)).toBe(true)
      expect((await ok(brewer, 'GET', '/brews')).length).toBe(1)
      await eventually(async () => (await agent.buffer()) === 0, 10_000, 'всё подтверждено')
    })

    it('перезапуск агента посреди варки: варка подхвачена из памяти, сервис её не закрыл', async () => {
      const ctx = await pyOnline()
      const { bid } = await startBrew(ctx)
      await ctx.agent.stop(true)                                                                 // та же память
      cleanup.push(() => ctx.agent.remove())
      const again = await PythonAgent.start(ctx.s.agentUrl, ctx.token, { state: ctx.agent.stateFile })
      cleanup.push(() => again.stop())
      await again.online()
      await again.push({ ...IDLE, 1: true, 104: 2, 101: 1, 144: 2, 6: 2, 10: 400 })
      await eventually(async () => (await temps(ctx.brewer, bid)).includes(40), 15_000, 'показание в партии')
      expect((await ok(ctx.brewer, 'GET', `/brews/${bid}`)).status).toBe('running')
    })

    it('конец варки, пока сервис стоял: после перезапуска — завершена, а не прервана', async () => {
      const ctx = await pyOnline()
      const { bid } = await startBrew(ctx)
      await ctx.s.stop()
      await ctx.agent.push({ 144: 4, 6: 1, 10: 1000 })
      await ctx.agent.push({ 6: 0 })
      await ctx.agent.push({ 1: false, 104: 0, 144: 0 })
      await ctx.s.start()
      const brewer = ctx.client()                                                                // новое приложение — войти заново
      await ok(brewer, 'POST', '/auth/login', { email: 'brewer@test.local', password: 'password123' })
      const brew = await eventually(async () => {
        const b = (await brewer.get(`/brews/${bid}`)).body
        return b && b.status !== 'running' && b
      }, 15_000, 'варка закрыта')
      expect(brew.status).toBe('finished')
      expect(brew.events.some((e: { kind: string }) => e.kind === 'end')).toBe(true)
      expect(await temps(brewer, bid)).toContain(100)
      expect((await ok(brewer, 'GET', '/brews')).length).toBe(1)
    })
  })
})
