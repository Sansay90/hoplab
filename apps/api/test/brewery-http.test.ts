// Пивоварня по HTTP сквозь настоящий сервис на порту и настоящего Python-агента с имитацией пивоварни
// (service/tests/test_brewery.py, test_resume.py, test_equipment.py::test_easybrew_added_before_the_agent): состояние,
// ограничения, команды, загрузка программы партии и запуск, полная варка, поток SSE (state, event, brew), push от
// событий пивоварни и кнопка из push, перезапуск сервиса и агента посреди варки.
import { afterEach, describe, expect, it } from 'vitest'
import { createAgent } from '../src/brewery'
import { devices, equipment } from '../src/db/schema'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { createClient } from './helpers'
import type { Client, TestApp } from './helpers'
import { shortRecipe } from './recipe'
import { DEFAULT_LIMITS } from '@hoplab/core'
import { eventually, rejection, waitFor } from './support/agent'
import { hasPythonAgent, IDLE, PythonAgent } from './support/python-agent'
import { TestServer } from './support/server'

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
async function ok(c: Client, method: Method, url: string, body?: unknown) {
  const res = await c.request(method, url, body)
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(200)
  return res.body
}

/** Поток SSE по сети: накопленный текст и ожидание кадра. */
async function sse(port: number, cookie: string | undefined) {
  const controller = new AbortController()
  const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { headers: { cookie: cookie ?? '' }, signal: controller.signal })
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  const box = { text: '' }
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        box.text += decoder.decode(value, { stream: true })
      }
    } catch {
      // поток закрыт тестом
    }
  })()
  return {
    res,
    get text() {
      return box.text
    },
    until: (piece: string, timeoutMs = 10_000) => waitFor(() => box.text.includes(piece), timeoutMs, `в потоке «${piece}»`),
    close: () => controller.abort(),
  }
}

describeDb('пивоварня по HTTP без агента', () => {
  const db = useTestDb()
  const cleanup: (() => Promise<unknown> | unknown)[] = []
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn()
  })

  it('без агента: гостю — 401 (ограничения — по умолчанию), «не в сети», рецепт сохраняется, команда — 503', async () => {
    const s = await new TestServer(testDatabaseUrl() ?? '').start()
    cleanup.push(() => s.stop())
    const guest = createClient(s.app as unknown as TestApp)
    const brewer = createClient(s.app as unknown as TestApp)
    await brewer.signup('brewer@test.local')
    expect((await guest.get('/state')).status).toBe(401)
    expect((await ok(guest, 'GET', '/limits')).maxSteps).toBe(9)
    expect((await ok(brewer, 'GET', '/state')).online).toBe(false)
    await ok(brewer, 'POST', '/recipes', shortRecipe)
    const res = await brewer.post('/pump', { on: false })
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ detail: 'пивоварня не в сети' })
    expect(await ok(brewer, 'GET', '/history')).toEqual([])
    expect(await ok(brewer, 'GET', '/events')).toEqual([])
    expect((await brewer.get('/history?minutes=0x10')).status).toBe(422)
  })

  it('кнопка из push (сервис-воркер): cookie входа и Origin своего сайта проходят, чужой Origin — 403', async () => {
    const s = await new TestServer(testDatabaseUrl() ?? '').start()
    cleanup.push(() => s.stop())
    const brewer = createClient(s.app as unknown as TestApp)
    await brewer.signup('brewer@test.local')
    const own = await brewer.post('/alert/confirm', undefined, { origin: 'http://localhost:3000' })
    expect(own.status).toBe(503)                                                                  // дошло до пивоварни: её нет
    const foreign = await brewer.post('/alert/confirm', undefined, { origin: 'https://evil.example' })
    expect(foreign.status).toBe(403)
    expect(foreign.body).toEqual({ detail: 'запрос с чужого сайта' })
  })

  it('загрузка: партия посчитана под одну пивоварню владельца, а управляет сайт другой — 409, программа не уходит', async () => {
    const s = await new TestServer(testDatabaseUrl() ?? '').start()
    cleanup.push(() => s.stop())
    const brewer = createClient(s.app as unknown as TestApp)
    const me = (await brewer.signup('brewer@test.local')).body.id as string
    const [a] = await db().insert(devices).values({ userId: me, tuyaId: 'tuya-a', name: 'Пивоварня A', limits: { ...DEFAULT_LIMITS, maxWatts: 2500 } }).returning()
    const [eq] = await db().insert(equipment).values({ userId: me, name: 'Пивоварня A', kind: 'easybrew', deviceId: a!.id, volume: 30, efficiency: 75 }).returning()
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid, equipmentId: eq!.id })).id
    expect((await brewer.post(`/brews/${bid}/upload`)).status).toBe(503)                     // та же пивоварня — дошло до неё: нет связи
    await db().insert(devices).values({ userId: me, tuyaId: 'tuya-b', name: 'Пивоварня B', createdAt: new Date(Date.now() + 1000) })
    const res = await brewer.post(`/brews/${bid}/upload`)                                     // сайт теперь управляет B
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ detail: 'партия рассчитана на другую пивоварню — загрузить можно только в неё' })
  })

  it('вход агентов: неудачные проверки токена с одного адреса ограничены — 31-я за 15 мин получает 429', async () => {
    const s = await new TestServer(testDatabaseUrl() ?? '').start()
    cleanup.push(() => s.stop())
    const url = `ws://127.0.0.1:${s.port}/api/agent`
    const statuses = []
    for (let i = 0; i < 31; i++) statuses.push(await rejection(url, 'nope'))
    expect(statuses.slice(0, 30).every(code => code === 403)).toBe(true)
    expect(statuses[30]).toBe(429)
  })
})

describe.skipIf(testDatabaseUrl() === undefined || !hasPythonAgent)('пивоварня по HTTP с Python-агентом', () => {
  const db = useTestDb()
  const cleanup: (() => Promise<unknown> | unknown)[] = []
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn()
  })

  /** Сервис и пивовар (вход по HTTP); agent — агент на связи с пивоварней в простое (online в test_brewery.py). */
  async function service() {
    const s = await new TestServer(testDatabaseUrl() ?? '').start()
    cleanup.push(() => s.stop())
    const client = () => createClient(s.app as unknown as TestApp)
    const brewer = client()
    const me = (await brewer.signup('brewer@test.local', 'password123', 'brewer')).body.id as string
    const token = await createAgent({ db: db() }, me, 'Тест')
    return { s, brewer, me, token, client }
  }

  async function online(ctx: Awaited<ReturnType<typeof service>>, state?: string) {
    const agent = await PythonAgent.start(ctx.s.agentUrl, ctx.token, state ? { state } : {})
    cleanup.push(() => agent.stop())
    await agent.online()
    await agent.push(IDLE)
    await eventually(async () => (await ctx.brewer.get('/state')).body?.online === true, 15_000, 'в сети')
    return agent
  }

  /** «Сварить», загрузить программу партии, запустить: варка идёт в партию (start_brew в test_resume.py). */
  async function startBrew(ctx: Awaited<ReturnType<typeof service>>, agent: PythonAgent, doc: object = shortRecipe) {
    const rid = (await ok(ctx.brewer, 'POST', '/recipes', doc)).id as string
    const bid = (await ok(ctx.brewer, 'POST', '/brews', { recipeId: rid })).id as string
    await ok(ctx.brewer, 'POST', `/brews/${bid}/upload`)
    await eventually(async () => (await ctx.brewer.get('/state')).body.deviceRecipe?.brewId === bid, 10_000, 'программа в пивоварне')
    await ok(ctx.brewer, 'POST', '/recipe/start')
    await agent.push({ 104: 2, 144: 1, 6: 2, 10: 250 })
    await eventually(async () => {
      const list = (await ctx.brewer.get('/brews')).body
      return list.length === 1 && list[0].status === 'running' && list[0].manual === false
    }, 10_000, 'варка идёт')
    return { rid, bid }
  }

  const temps = async (c: Client, bid: string) => (await ok(c, 'GET', `/brews/${bid}/readings`)).map((p: number[]) => p[1])

  it('ограничения от агента: рецепт и партия проверяются по ним; мощность сверх потолка — 400 при загрузке', async () => {
    const ctx = await service()
    await online(ctx)
    const { brewer } = ctx
    const limits = await ok(brewer, 'GET', '/limits')
    expect(limits).toMatchObject({ maxWatts: 2500, wattsStep: 100 })
    const rid = (await ok(brewer, 'POST', '/recipes', { ...shortRecipe, boil: { ...shortRecipe.boil, watts: 2600 } })).id
    expect((await ok(brewer, 'GET', `/recipes/${rid}`)).boil.watts).toBeNull()                 // у рецепта мощности нет
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid, watts: [2500, 1500, 1000, 2600] })).id
    const res = await brewer.post(`/brews/${bid}/upload`)
    expect(res.status).toBe(400)
    expect(res.body.detail).toContain('мощность 2600')                                           // пивоварня такую не примет
    // рецепт сохраняется с проверкой программы по ограничениям своей пивоварни, а не по умолчанию
    await db().update(devices).set({ limits: { ...limits, maxSteps: 2 } })
    const saved = await brewer.post('/recipes', shortRecipe)
    expect(saved.status).toBe(400)
    expect(saved.body.detail).toBe('шагов должно быть 1…2, а не 4')
  })

  it('мощность ТЭНа партии — в программе пивоварни; без неё — потолок модели; свой нагрев — шаг перед первой паузой', async () => {
    const ctx = await service()
    await online(ctx)
    const { brewer } = ctx
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const loaded = async (bid: string) => {
      await ok(brewer, 'POST', `/brews/${bid}/upload`)
      return eventually(async () => {
        const r = (await brewer.get('/state')).body.deviceRecipe
        return r?.brewId === bid && r
      }, 10_000, 'программа в пивоварне')
    }
    const batch = await ok(brewer, 'POST', '/brews', { recipeId: rid, watts: [1500, 1500, 2000, 2400] })
    expect((await loaded(batch.id)).steps.map((st: { watts: number }) => st.watts)).toEqual([1500, 1500, 2000, 2400])
    expect((await ok(brewer, 'GET', '/equipment'))[0].watts).toEqual({ mash: [1500, 1500, 2000], boil: 2400, heat: null })
    const plain = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    expect((await loaded(plain.id)).steps.map((st: { watts: number }) => st.watts)).toEqual([2500, 2500, 2500, 2500])
    const heated = await ok(brewer, 'POST', '/brews', { recipeId: rid, watts: [1500, 1500, 2000, 2400], heatWatts: 2500 })
    const program = await loaded(heated.id)
    expect(program.steps.slice(0, 2).map((st: { temp: number; minutes: number; watts: number }) => [st.temp, st.minutes, st.watts]))
      .toEqual([[30, 1, 2500], [30, 2, 1500]])
    expect(program.steps).toHaveLength(5)
  })

  it('ошибки команд: неверные данные — 400, подсказки нет — 400, закладки не ждём — 404 со своим текстом', async () => {
    const ctx = await service()
    await online(ctx)
    expect((await ctx.brewer.post('/manual', { setpoint: 10, minutes: 5, watts: 1000 })).status).toBe(400)
    expect((await ctx.brewer.post('/alert/confirm')).status).toBe(400)
    const res = await ctx.brewer.post('/additions/7/ack')
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ detail: 'такой закладки не ждём' })
  })

  it('«Сварить» на подключённой пивоварне: программа партии с её id, запущенная — варка в партии; выключили — прервана', async () => {
    const ctx = await service()
    const agent = await online(ctx)
    const { brewer } = ctx
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const batch = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    expect(batch).toMatchObject({ status: 'running', manual: true, equipment: { name: 'Имитация' } })
    await ok(brewer, 'POST', `/brews/${batch.id}/upload`)
    await eventually(async () => (await brewer.get('/state')).body.deviceRecipe?.brewId === batch.id, 10_000, 'программа')
    await ok(brewer, 'POST', '/recipe/start')
    await agent.push({ 104: 2, 144: 1, 6: 2, 10: 250 })
    await eventually(async () => (await brewer.get('/state')).body.brewId === batch.id, 10_000, 'варка партии')
    await agent.push({ 1: false, 104: 0, 144: 0 })                                              // выключили на первом шаге
    const done = await eventually(async () => {
      const b = (await brewer.get(`/brews/${batch.id}`)).body
      return b.status === 'stopped' && b
    }, 10_000, 'прервана')
    expect(done).toMatchObject({ manual: false, recipe: { id: rid }, snapshot: { name: shortRecipe.name } })
    expect(done.brewDay.find((st: { kind: string }) => st.kind === 'mash_in').measures).toEqual([])
    expect((await ok(brewer, 'GET', '/brews')).map((b: { id: string }) => b.id)).toEqual([batch.id])
    expect(done.phase).toBe('brewday')
    expect(done.brewDay[done.currentStep].kind).toBe('heat')
    expect((await ok(brewer, 'POST', `/brews/${batch.id}/finish`)).phase).toBe('fermenting')
    expect((await brewer.post(`/brews/${batch.id}/upload`)).status).toBe(409)                  // день позади
  })

  it('две загрузки подряд: «Запустить» со страницы партии А, когда загружена Б, — 409, команда не уходит', async () => {
    const ctx = await service()
    const agent = await online(ctx)
    const { brewer } = ctx
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const a = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    const b = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    await ok(brewer, 'POST', `/brews/${a}/upload`)
    await ok(brewer, 'POST', `/brews/${b}/upload`)                                              // вторая вкладка — позже
    await eventually(async () => (await brewer.get('/state')).body.deviceRecipe?.brewId === b, 10_000, 'программа Б')
    const writes = (await agent.writes()).length
    const refused = await brewer.post(`/recipe/start?brew=${a}`)
    expect(refused.status).toBe(409)
    expect(refused.body).toEqual({ detail: 'в пивоварню загружена программа другой партии — загрузите эту заново' })
    // партия проверяется до команды: нет такой или чужая — 404, варочный день позади — 409
    expect((await brewer.post('/recipe/start?brew=не-партия')).body).toEqual({ detail: 'варка не найдена' })
    const other = ctx.client()
    await other.signup('other@test.local')
    const foreign = (await ok(other, 'POST', '/brews', { recipeId: (await ok(other, 'POST', '/recipes', shortRecipe)).id })).id
    expect((await brewer.post(`/recipe/start?brew=${foreign}`)).status).toBe(404)
    const done = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    await ok(brewer, 'POST', `/brews/${done}/finish`)
    const finished = await brewer.post(`/recipe/start?brew=${done}`)
    expect(finished.status).toBe(409)
    expect(finished.body).toEqual({ detail: 'варочный день этой партии позади — запускать её программу не нужно' })
    expect(await agent.writes()).toHaveLength(writes)                                           // пивоварне ничего не ушло
    expect((await brewer.post(`/recipe/start?brew=${'x'.repeat(65)}`)).status).toBe(422)
    await ok(brewer, 'POST', `/recipe/start?brew=${b}`)                                         // своя партия — запускается
    expect((await agent.writes()).slice(-3)).toEqual([{ 1: true }, { 101: 1 }, { 2: true }])
  })

  it('агент уже записал Б, а снимок в хабе ещё А: «Запустить» А — 409 от агента, в пивоварню ничего не записано', async () => {
    const ctx = await service()
    const agent = await online(ctx)
    const { brewer } = ctx
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const a = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    const b = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    await ok(brewer, 'POST', `/brews/${b}/upload`)
    await eventually(async () => (await brewer.get('/state')).body.deviceRecipe?.brewId === b, 10_000, 'программа Б')
    // снимок в хабе отстал от агента: хаб всё ещё думает, что загружена А
    const [device] = await db().select().from(devices)
    const stale = ctx.s.hub.snapshot(device!.id)
    stale.deviceRecipe = { ...stale.deviceRecipe!, brewId: a }
    expect((await ok(brewer, 'GET', '/state')).deviceRecipe.brewId).toBe(a)                  // проверку по снимку А проходит
    const writes = (await agent.writes()).length
    const refused = await brewer.post(`/recipe/start?brew=${a}`)
    expect(refused.status).toBe(409)
    expect(refused.body).toEqual({ detail: 'в пивоварню загружена программа другой партии — загрузите эту заново' })
    expect(await agent.writes()).toHaveLength(writes)
  })

  it('полная варка через HTTP: загрузка, старт, подсказка и кнопка, закладка, конец; поток SSE и push владельцу', async () => {
    const ctx = await service()
    const agent = await online(ctx)
    const { s, brewer } = ctx
    const stream = await sse(s.port, brewer.cookie)
    cleanup.push(() => stream.close())
    await stream.until('retry: 2000\n\nevent: state\ndata: {"online":true')                       // первый кадр — свежее состояние
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
    await ok(brewer, 'POST', `/brews/${bid}/upload`)
    expect((await agent.writes()).some(w => '128' in w)).toBe(true)                             // программа записана
    const deviceRecipe = await eventually(async () => (await brewer.get('/state')).body.deviceRecipe, 10_000, 'программа')
    expect(deviceRecipe.id).toBe(rid)
    expect(deviceRecipe.steps[0].name).toBe('Пауза 1')
    await ok(brewer, 'PUT', `/recipes/${rid}`, { ...shortRecipe, name: 'Переименован' })      // программа партии — снимок
    expect((await ok(brewer, 'GET', '/state')).deviceRecipe.name).toBe(shortRecipe.name)

    await ok(brewer, 'POST', '/recipe/start')
    expect((await agent.writes()).slice(-3)).toEqual([{ 1: true }, { 101: 1 }, { 2: true }])  // включить → «рецепт» → старт
    await agent.push({ 104: 2, 144: 1, 6: 2, 10: 250 })
    for (const t of [260, 280, 300]) await agent.push({ 10: t })
    await agent.push({ 143: 1 })                                                                 // подсказка: засыпь солода
    await stream.until('event: event\ndata: {"kind":"alert"')
    await stream.until(`event: brew\ndata: {"id":"${bid}"}`)
    const alert = await waitFor(() => s.push.sent.find(p => p.note.tag === 'alert'), 10_000, 'push о подсказке')
    expect(alert).toEqual({ userId: ctx.me, note: {
      title: 'Засыпьте солод', body: 'Подтвердите, когда солод будет в корзине', tag: 'alert', urgent: true,
      action: { title: 'Подтвердить', path: expect.stringMatching(/^\/api\/alert\/confirm\?device=[\w-]+&alert=malt$/) },
    } })
    // кнопка в уведомлении: сервис-воркер шлёт POST на path с cookie входа и Origin своего сайта
    const pressed = await brewer.post(alert.note.action!.path.replace(/^\/api/, ''), undefined, { origin: 'http://localhost:3000' })
    expect(pressed.status).toBe(200)
    await eventually(async () => (await brewer.get('/state')).body.alert === null, 10_000, 'подсказка снята')
    // та же кнопка ещё раз (уведомление осталось открытым): подсказки уже нет — 409, команда пивоварне не уходит
    const writes = (await agent.writes()).length
    const stale = await brewer.post(alert.note.action!.path.replace(/^\/api/, ''), undefined, { origin: 'http://localhost:3000' })
    expect(stale.status).toBe(409)
    expect(stale.body).toEqual({ detail: 'пивоварня ждёт уже другого подтверждения — откройте приложение' })
    expect((await agent.writes()).length).toBe(writes)
    // в браузере вошли под другим аккаунтом — кнопка не подтвердит его пивоварню
    const other = ctx.client()
    await other.signup('other@test.local')
    const foreign = await other.post(alert.note.action!.path.replace(/^\/api/, ''), undefined, { origin: 'http://localhost:3000' })
    expect(foreign.status).toBe(409)
    expect(foreign.body).toEqual({ detail: 'кнопка — от другой пивоварни: откройте приложение' })
    await agent.push({ 144: 4, 6: 3, 10: 1000 })                                                 // кипячение, отсчёт пошёл
    await agent.push({ 6: 2 })                                                                   // закладка «за 2 мин»
    const pending = await eventually(async () => {
      const p = (await brewer.get('/state')).body.additionsPending
      return p.length > 0 && p
    }, 10_000, 'закладка ждёт')
    expect(pending.map((a: { minutes: number }) => a.minutes)).toEqual([2])
    expect(pending[0].label).toBe('Тест-хмель А 10 г')
    const addition = await waitFor(() => s.push.sent.find(p => p.note.tag === 'addition-2'), 10_000, 'push о закладке')
    expect(addition.note).toMatchObject({ title: 'Заложите: Тест-хмель А 10 г', body: 'За 2 мин до конца кипячения', urgent: true,
      action: { title: 'Заложил', path: expect.stringMatching(new RegExp(`^/api/additions/2/ack\\?device=[\\w-]+&brew=${bid}$`)) } })
    await ok(brewer, 'POST', addition.note.action!.path.replace(/^\/api/, ''))
    await agent.push({ 6: 0 })
    await agent.push({ 1: false, 104: 0, 144: 0 })                                              // конец программы

    const brews = await eventually(async () => {
      const list = (await brewer.get('/brews')).body.filter((b: { status: string }) => b.status === 'finished')
      return list.length > 0 && list
    }, 15_000, 'варка завершена')
    expect(brews).toHaveLength(1)
    expect(brews[0]).toMatchObject({ id: bid, recipeId: rid })
    const detail = await ok(brewer, 'GET', `/brews/${bid}`)
    const kinds = new Set(detail.events.map((e: { kind: string }) => e.kind))
    for (const k of ['alert', 'alertCleared', 'step', 'addition', 'added', 'end']) expect(kinds, k).toContain(k)
    expect((await temps(brewer, bid)).slice(0, 4)).toEqual([25, 26, 28, 30])
    const step = detail.brewDay[detail.currentStep]
    expect(detail.phase).toBe('brewday')
    expect(step.kind).toBe('chill')
    expect(step.at).not.toBeNull()
    expect(detail.brewDay.filter((st: { kind: string }) => ['heat', 'mash_in', 'boil'].includes(st.kind)).every((st: { at: number | null }) => st.at !== null)).toBe(true)
    expect(detail).toMatchObject({ manual: false, plan: null, equipment: { name: 'Имитация' } })
    expect(s.push.sent.some(p => p.note.tag === 'end')).toBe(true)
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'og', value: 1.048 })
    expect((await ok(brewer, 'GET', '/brews'))[0].og).toBe(1.048)
    expect((await ok(brewer, 'GET', '/events')).length).toBeGreaterThanOrEqual(6)
    expect((await ok(brewer, 'GET', `/brews?recipe=${rid}`))[0].id).toBe(bid)
    expect(await ok(brewer, 'GET', '/brews?recipe=not-an-id')).toEqual([])

    await agent.stop()
    await eventually(async () => (await brewer.get('/state')).body.online === false, 10_000, 'не в сети')
    await stream.until('event: state\ndata: {"online":false')
    expect((await brewer.post('/pump', { on: false })).status).toBe(503)
  })

  it('чужая пивоварня не видна: состояние «не в сети», команды — 503, варок нет', async () => {
    const ctx = await service()
    await online(ctx)
    const other = ctx.client()
    await other.signup('other@test.local')
    expect((await ok(other, 'GET', '/state')).online).toBe(false)
    expect((await other.post('/pump', { on: true })).status).toBe(503)
    expect(await ok(other, 'GET', '/brews')).toEqual([])
    expect(await ok(other, 'GET', '/events')).toEqual([])
  })

  it('пивоварня агента — оборудование: основное, подключено; привязанную не удалить; правка — можно', async () => {
    const ctx = await service()
    expect(await ok(ctx.brewer, 'GET', '/equipment')).toEqual([])
    await online(ctx)
    const [e] = await ok(ctx.brewer, 'GET', '/equipment')
    expect(e).toMatchObject({ kind: 'easybrew', connected: true, main: true, name: 'Имитация', controlled: true })
    expect((await ctx.brewer.delete(`/equipment/${e.id}`)).status).toBe(409)
    const saved = await ok(ctx.brewer, 'PUT', `/equipment/${e.id}`, { name: 'Easy Brew 40', volume: 30, efficiency: 83, evaporation: 3.5 })
    expect(saved).toMatchObject({ name: 'Easy Brew 40', efficiency: 83, connected: true })
  })

  it('заранее добавленная Easy Brew получает пивоварню агента — то же оборудование, им управляет сайт', async () => {
    const ctx = await service()
    const planned = await ok(ctx.brewer, 'POST', '/equipment', { name: 'Моя Easy Brew', kind: 'easybrew', volume: 30 })
    expect(planned.connected).toBe(false)
    await online(ctx)
    const [e] = await ok(ctx.brewer, 'GET', '/equipment')
    expect(e).toMatchObject({ id: planned.id, connected: true, name: 'Моя Easy Brew', controlled: true })
    expect(planned.controlled).toBe(false)
  })

  it('чужой опубликованный рецепт сварили на пивоварне — «сколько раз варили» (разлитые) видят все', async () => {
    const ctx = await service()
    const author = ctx.client()
    await author.signup('author@test.local', 'password123', 'author')
    await db().$client.query('update users set email_verified_at = now() where email = \'author@test.local\'')
    const rid = (await ok(author, 'POST', '/recipes', shortRecipe)).id
    await ok(author, 'PUT', `/recipes/${rid}/visibility`, { visibility: 'public' })
    const agent = await online(ctx)
    const bid = (await ok(ctx.brewer, 'POST', '/brews', { recipeId: rid })).id
    await ok(ctx.brewer, 'POST', `/brews/${bid}/upload`)
    await eventually(async () => (await ctx.brewer.get('/state')).body.deviceRecipe?.brewId === bid, 10_000, 'программа')
    await ok(ctx.brewer, 'POST', '/recipe/start')
    await agent.push({ 104: 2, 144: 1, 6: 2, 10: 250 })
    const brews = await eventually(async () => {
      const list = (await ctx.brewer.get('/brews')).body
      return list[0]?.manual === false && list
    }, 10_000, 'варка')
    expect(brews[0].recipeId).toBe(rid)
    const guest = ctx.client()
    expect((await ok(guest, 'GET', '/recipes'))[0].brewsTotal).toBe(0)
    await ok(ctx.brewer, 'POST', `/brews/${bid}/entries`, { kind: 'package' })
    expect((await ok(guest, 'GET', '/recipes'))[0].brewsTotal).toBe(1)
    expect((await ok(author, 'GET', `/recipes/${rid}`)).meta.brewsTotal).toBe(1)
  })

  it('перезапуск сервиса посреди варки: записанное агентом без связи — в партии, снова на связи', async () => {
    const ctx = await service()
    const agent = await online(ctx)
    const { bid } = await startBrew(ctx, agent)
    await ctx.s.stop()
    for (const t of [410, 420, 430]) await agent.push({ 10: t })
    await agent.push({ 143: 2 })                                                                 // «конец затирания» без сервиса
    await ctx.s.start()
    const brewer = ctx.client()
    await ok(brewer, 'POST', '/auth/login', { email: 'brewer@test.local', password: 'password123' })
    await eventually(async () => {
      const all = await temps(brewer, bid)
      return [41, 42, 43].every(t => all.includes(t))
    }, 15_000, 'показания после перезапуска')
    await eventually(async () => (await ok(brewer, 'GET', `/brews/${bid}`)).events
      .some((e: { kind: string; alert: string | null }) => e.kind === 'alert' && e.alert === 'mashEnd'), 10_000, 'событие')
    await eventually(async () => (await brewer.get('/state')).body.online === true, 10_000, 'снова на связи')
  })

  it('перезапуск агента посреди варки: варка подхвачена из памяти, сервис её не закрыл', async () => {
    const ctx = await service()
    const agent = await online(ctx)
    const { bid } = await startBrew(ctx, agent)
    await agent.stop(true)
    cleanup.push(() => agent.remove())
    const again = await PythonAgent.start(ctx.s.agentUrl, ctx.token, { state: agent.stateFile })
    cleanup.push(() => again.stop())
    await again.online()
    await again.push({ ...IDLE, 1: true, 104: 2, 101: 1, 144: 2, 6: 2, 10: 400 })
    await eventually(async () => (await temps(ctx.brewer, bid)).includes(40), 15_000, 'показание в партии')
    expect((await ok(ctx.brewer, 'GET', `/brews/${bid}`)).status).toBe('running')
  })

  it('конец варки, пока сервис стоял: после перезапуска — завершена, а не прервана', async () => {
    const ctx = await service()
    const agent = await online(ctx)
    const { bid } = await startBrew(ctx, agent)
    await ctx.s.stop()
    await agent.push({ 144: 4, 6: 1, 10: 1000 })
    await agent.push({ 6: 0 })
    await agent.push({ 1: false, 104: 0, 144: 0 })
    await ctx.s.start()
    const brewer = ctx.client()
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
