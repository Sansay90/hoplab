// Варочный день партии: шаги из рецепта партии, текущий шаг по записям «step» и по событиям пивоварни, таймеры шагов,
// к которым перешёл пивовар (что и когда сработает — планировщику), конец дня — дрожжи, «закончить» или полтора суток
// без них; партии с пивоварни — шов для хаба (service/tests/test_brewday.py; journal.py — start_brew, finish_brew,
// update_brew, close_brews). Уведомления, push и поток SSE — вторая часть шага 5 и шаг 6.
import { DAY_SPAN, uuidv7 } from '@hoplab/core'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import {
  brewDayTimers, brewOwner, closeDeviceBrews, closeStaleDays, finishDeviceBrew, nextBrewDayAt, runningDeviceBrew, startDeviceBrew,
  updateDeviceBrew,
} from '../src/brews'
import { brewReminders, brews, devices, equipment, events, readings } from '../src/db/schema'
import { describeDb, useTestDb } from './db'
import type { Client } from './helpers'
import { people, shortRecipe } from './recipe'

const now = () => Date.now() / 1000
const date = (seconds: number) => new Date(Math.round(seconds * 1000))

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
async function ok(c: Client, method: Method, url: string, body?: unknown) {
  const res = await c.request(method, url, body)
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(200)
  return res.body
}

describeDb('варочный день', () => {
  const db = useTestDb()

  async function setup() {
    const p = await people(db())
    const brewer = p.second
    const me = (await ok(brewer, 'GET', '/auth/me')).id as string
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id as string
    return { ...p, brewer, me, rid, deps: { db: db() } }
  }

  /** Пивоварня пользователя, заведённая агентом, — его оборудование Easy Brew. */
  async function brewery(userId: string, tuyaId = 'tuya-1') {
    const [device] = await db().insert(devices).values({ userId, tuyaId, name: 'Easy Brew' }).returning()
    const [eq] = await db().insert(equipment).values({
      userId, name: 'Easy Brew', kind: 'easybrew', deviceId: device!.id, volume: 30, efficiency: 75, evaporation: 3.5,
    }).returning()
    return { device: device!.id, equipment: eq!.id }
  }

  it('шаги — из рецепта партии; подготовка — с начала варки', async () => {
    const { brewer, rid } = await setup()
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    const steps = brew.brewDay
    expect(steps.map((s: { kind: string }) => s.kind)).toEqual(['prepare', 'heat', 'mash_in', 'rest', 'rest', 'rest', 'sparge', 'boil', 'chill', 'pitch'])
    expect(steps.map((s: { index: number }) => s.index)).toEqual([...Array(10).keys()])
    expect(steps[1].temp).toBe(30)
    expect(steps[2].measures).toEqual(['mash_temp'])
    expect(steps[3]).toMatchObject({ name: 'Пауза 1', temp: 30, minutes: 2, measures: ['ph', 'mash_gravity'] })
    expect(steps[4].measures).toEqual(['mash_gravity'])
    expect(steps[6].measures).toEqual(['first_wort', 'preboil_volume', 'preboil_gravity'])
    expect(steps[7].minutes).toBe(3)
    expect(steps[7].additions.map((a: { minutes: number }) => a.minutes)).toEqual([2, 1])
    expect(steps[7].additions[0].label).toBe('Тест-хмель А 10 г')
    expect(steps[8].measures).toEqual(['og', 'fermenter_volume'])
    expect(steps[9].measures).toEqual(['pitch_temp'])
    expect(brew.currentStep).toBe(0)
    expect(brew.phase).toBe('brewday')
    expect(steps[0].at).toBe(brew.startedAt)
    expect(steps[1].at).toBeNull()
  })

  it('таймеры шагов: к сроку — ровно к нему, без повторов; кипячение — закладки и конец; дрожжи — день позади', async () => {
    const { brewer, rid, deps } = await setup()
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
    const bad = await brewer.post(`/brews/${bid}/entries`, { kind: 'step', value: 42 })
    expect(bad.body).toEqual({ detail: 'такого шага в варочном дне нет' })
    const t0 = now() - 30
    const step = await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 3, at: t0 })   // первая пауза, 2 мин
    expect(step.text).toBe('Пауза 1')

    expect(await brewDayTimers(deps, date(t0 + 60))).toEqual([])
    expect((await nextBrewDayAt(deps, date(t0 + 60)))?.getTime()).toBe(date(t0 + 120).getTime())     // проснуться к концу паузы
    const [due] = await brewDayTimers(deps, date(t0 + 121))
    expect(due).toMatchObject({ brewId: bid, remember: ['step-3'], name: shortRecipe.name })
    expect(due!.notify).toHaveLength(1)
    expect(due!.notify[0]!.title).toBe('Пауза 1 — 2 мин прошло')
    expect(due!.notify[0]!.text).toMatch(/^Дальше — Пауза 2/)
    expect(await brewDayTimers(deps, date(t0 + 121), uuidv7())).toEqual([])                         // только эта партия
    // планировщик (шаг 5Б) отмечает отработанное — дальше без повторов
    await db().insert(brewReminders).values({ brewId: bid, key: 'step-3', sentAt: date(t0 + 121), silent: false })
    expect(await brewDayTimers(deps, date(t0 + 200))).toEqual([])
    expect(await nextBrewDayAt(deps, date(t0 + 200))).toBeNull()

    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 7, at: t0 + 300 })      // кипячение 3 мин
    const [add] = await brewDayTimers(deps, date(t0 + 361), bid)
    expect(add!.remember).toEqual(['add-7-2'])                                                    // закладка за 2 мин до конца
    await db().insert(brewReminders).values({ brewId: bid, key: 'add-7-2', sentAt: date(t0 + 361), silent: false })
    const [end] = await brewDayTimers(deps, date(t0 + 485))
    expect(end!.remember).toEqual(['add-7-1', 'step-7'])                                          // за 1 мин и конец кипячения
    expect(end!.notify.map(r => r.title)).toEqual(['Закладка: Тест-хмель Б 5 г', 'Кипячение закончено'])
    const [late] = await brewDayTimers(deps, date(t0 + 300 + 3 * 3600))                          // сервис стоял — молча
    expect(late).toMatchObject({ remember: ['add-7-1', 'step-7'], notify: [] })

    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'pitch' })                          // дрожжи — день позади
    const done = await ok(brewer, 'GET', `/brews/${bid}`)
    expect(done).toMatchObject({ status: 'finished', phase: 'fermenting', currentStep: 9 })
    expect(await brewDayTimers(deps, date(t0 + 3600))).toEqual([])
  })

  it('брошенный день через полтора суток кончается сам — партия к брожению', async () => {
    const { brewer, rid, deps, me } = await setup()
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    expect((await ok(brewer, 'GET', '/brews?phase=brewday&limit=1')).map((b: { id: string }) => b.id)).toEqual([brew.id])
    expect(await closeStaleDays(deps, date(brew.startedAt + DAY_SPAN - 60))).toEqual([])
    expect((await ok(brewer, 'GET', `/brews/${brew.id}`)).phase).toBe('brewday')
    expect(await closeStaleDays(deps, date(brew.startedAt + DAY_SPAN + 60))).toEqual([{ brewId: brew.id, userId: me }])
    const closed = await ok(brewer, 'GET', `/brews/${brew.id}`)
    expect(closed).toMatchObject({ phase: 'fermenting', status: 'finished' })
    expect(closed.endedAt).toBeCloseTo(brew.startedAt, 2)                                         // кончился в день варки
    expect(await ok(brewer, 'GET', '/brews?phase=brewday')).toEqual([])
    expect((await ok(brewer, 'GET', '/brews?phase=fermenting')).map((b: { id: string }) => b.id)).toEqual([brew.id])
    expect(await ok(brewer, 'GET', '/brews?phase=packaged')).toEqual([])
    expect(await closeStaleDays(deps, date(brew.startedAt + 2 * DAY_SPAN))).toEqual([])          // второй раз — нечего
  })

  it('программа «идёт», а агент пропал: через полтора суток без замеров она прервана, день позади', async () => {
    const { brewer, rid, deps, me } = await setup()
    const { device } = await brewery(me)
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    await db().update(brews).set({ source: 'device', deviceId: device, status: 'running' }).where(eq(brews.id, brew.id))
    expect((await brewer.post(`/brews/${brew.id}/finish`)).status).toBe(409)
    expect(await closeStaleDays(deps, date(brew.startedAt + DAY_SPAN - 60))).toEqual([])
    expect((await ok(brewer, 'GET', `/brews/${brew.id}`)).status).toBe('running')
    // замер внутри полутора суток — агент жив, не трогаем
    await db().insert(readings).values({ deviceId: device, brewId: brew.id, at: date(brew.startedAt + 600), temp: 66 })
    expect(await closeStaleDays(deps, date(brew.startedAt + 600 + DAY_SPAN - 60))).toEqual([])
    expect(await closeStaleDays(deps, date(brew.startedAt + 600 + DAY_SPAN + 60))).toEqual([{ brewId: brew.id, userId: me }])
    const done = await ok(brewer, 'GET', `/brews/${brew.id}`)
    expect(done).toMatchObject({ status: 'stopped', phase: 'fermenting' })
    expect(done.endedAt).toBeCloseTo(brew.startedAt + 600, 2)                                     // в последний замер
  })

  it('текущий шаг по событиям пивоварни; температуру затора пишет она — замера на засыпи нет', async () => {
    const { brewer, rid, me } = await setup()
    const { device } = await brewery(me)
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    await db().update(brews).set({ source: 'device', deviceId: device }).where(eq(brews.id, brew.id))
    const t0 = brew.startedAt
    await db().insert(events).values([
      { deviceId: device, brewId: brew.id, at: date(t0 + 10), kind: 'step', text: 'Шаг 1', data: { step: 1 } },
      { deviceId: device, brewId: brew.id, at: date(t0 + 20), kind: 'alert', text: 'Засыпьте солод', data: { alert: 'malt' } },
    ])
    const got = await ok(brewer, 'GET', `/brews/${brew.id}`)
    expect(got.currentStep).toBe(2)                                                               // засыпь
    expect(got.brewDay[2].at).toBeCloseTo(t0 + 20, 2)
    expect(got.brewDay[2].measures).toEqual([])
    expect(got.events).toEqual([
      { kind: 'step', text: 'Шаг 1', at: expect.closeTo(t0 + 10, 2), step: 1 },
      { kind: 'alert', text: 'Засыпьте солод', at: expect.closeTo(t0 + 20, 2), alert: 'malt' },
    ])
    await ok(brewer, 'POST', `/brews/${brew.id}/entries`, { kind: 'mash_temp', value: 64 })     // записанный замер остаётся
    expect((await ok(brewer, 'GET', `/brews/${brew.id}`)).brewDay[2].measures).toEqual(['mash_temp'])
  })

  it('хаб: программа от «Сварить» идёт в партию — в одной транзакции с её событием; повтор не задваивает', async () => {
    const { brewer, rid, me, client } = await setup()
    const { device, equipment: eid } = await brewery(me)
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid, equipmentId: eid, watts: [2500, 1500, 1000, 2500] })
    const program = { name: shortRecipe.name, id: rid, brewId: brew.id, steps: [{ temp: 30, minutes: 2, watts: 2500, additions: [], boil: false }] }
    const t = now()
    const change = await db().transaction(async (tx) => {
      const started = await startDeviceBrew(tx, { deviceId: device, userId: me, brewId: brew.id, name: 'Варка', recipeId: rid, program, at: t })
      await tx.insert(events).values({ deviceId: device, brewId: started!.brewId, at: date(t + 5), kind: 'step', text: 'Шаг 1', data: { step: 1 } })
      return started
    })
    expect(change).toEqual({ userId: me, brewId: brew.id })
    const got = await ok(brewer, 'GET', `/brews/${brew.id}`)
    expect(got).toMatchObject({ manual: false, status: 'running', recipe: program, equipment: { id: eid }, name: shortRecipe.name })
    expect(got.startedAt).toBeCloseTo(t, 2)
    expect(got.snapshot.mash[0].watts).toBe(2500)                                                 // рецепт партии — от «Сварить»
    expect(got.currentStep).toBe(1)                                                               // шаг 1 программы — нагрев
    expect(await brewOwner(db(), brew.id)).toEqual({ deviceId: device, userId: me })
    expect(await runningDeviceBrew(db(), device)).toEqual({ userId: me, brewId: brew.id })

    expect(await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: brew.id, name: 'Варка', at: t + 60 })).toBeNull()
    const other = client()
    await other.signup('other@test.local')
    const foreign = (await ok(other, 'POST', '/brews', { recipeId: (await ok(other, 'POST', '/recipes', shortRecipe)).id })).id
    expect(await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: foreign, name: 'Чужая', at: t })).toBeNull()   // чужую не подхватываем
    expect((await ok(other, 'GET', `/brews/${foreign}`)).manual).toBe(true)
    expect(await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: 'мусор', name: 'x', at: t })).toBeNull()
    expect(await brewOwner(db(), 'мусор')).toBeNull()
    expect(await brewOwner(db(), uuidv7())).toBeNull()
  })

  it('хаб: новая варка — рецепт свой или опубликованный под оборудование пивоварни; чужой личный не привязывается', async () => {
    const { brewer, owner, me, rid } = await setup()
    const { device } = await brewery(me)
    const published = (await ok(owner, 'POST', '/recipes', { ...shortRecipe, name: 'Опубликованный', batch: { volume: 20, efficiency: 70 },
      fermentables: [{ name: 'Пилснер', amount: 4 }], yeasts: [{ name: 'US-05', attenuation: 80 }] })).id
    await ok(owner, 'PUT', `/recipes/${published}/visibility`, { visibility: 'public' })
    const hidden = (await ok(owner, 'POST', '/recipes', { ...shortRecipe, name: 'Личный автора' })).id
    const t = now() - 600

    const a = uuidv7()
    expect(await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: a, name: 'Опубликованный', recipeId: published, program: {}, at: t }))
      .toEqual({ userId: me, brewId: a })
    const brewA = await ok(brewer, 'GET', `/brews/${a}`)
    expect(brewA).toMatchObject({ recipeId: published, manual: false, status: 'running', recipe: null })   // пустая программа — нет
    expect(brewA.snapshot.batch).toEqual({ volume: 30, efficiency: 75, evaporation: 3.5 })      // под оборудование пивоварни
    expect(brewA.snapshot.fermentables[0].amount).toBeCloseTo(4 * 30 / 20 * 70 / 75, 3)
    expect(brewA.plan.volume).toBe(30)
    expect(brewA.brewDay[2].measures).toEqual([])                                                 // затор меряет пивоварня

    const b = uuidv7()
    await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: b, name: 'Чужой личный', recipeId: hidden, at: t + 60 })
    expect(await ok(brewer, 'GET', `/brews/${b}`)).toMatchObject({ recipeId: null, snapshot: null, plan: null, brewDay: [] })
    const c = uuidv7()
    await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: c, name: 'Свой', recipeId: rid, at: t + 120 })
    expect((await ok(brewer, 'GET', `/brews/${c}`)).recipeId).toBe(rid)
    expect(await runningDeviceBrew(db(), device)).toEqual({ userId: me, brewId: c })              // последняя начатая

    // hello: агент ведёт только c — остальные идущие прерваны
    const closed = await closeDeviceBrews(db(), device, new Set([c, 'мусор']), date(t + 300))
    expect(closed.map(x => x.brewId).toSorted()).toEqual([a, b].toSorted())
    expect(await ok(brewer, 'GET', `/brews/${a}`)).toMatchObject({ status: 'stopped', endedAt: expect.closeTo(t + 300, 2) })
    expect(await closeDeviceBrews(db(), device, [])).toEqual([{ brewId: c, userId: me }])
  })

  it('хаб: расход электричества и конец программы; повтор — без изменений', async () => {
    const { brewer, me } = await setup()
    const { device } = await brewery(me)
    const id = uuidv7()
    const t = now() - 3600
    await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: id, name: 'Варка', at: t })
    await updateDeviceBrew(db(), id, { energyWh: 1234.5 })
    await updateDeviceBrew(db(), 'мусор', { energyWh: 1 })
    expect((await ok(brewer, 'GET', `/brews/${id}`)).energyWh).toBe(1234.5)
    expect(await finishDeviceBrew(db(), id, { status: 'странный', energyWh: 2000, at: t + 1800 })).toEqual({ userId: me, brewId: id })
    const done = await ok(brewer, 'GET', `/brews/${id}`)
    expect(done).toMatchObject({ status: 'stopped', energyWh: 2000, endedAt: expect.closeTo(t + 1800, 2), phase: 'brewday' })   // конец программы — не конец дня
    expect(await finishDeviceBrew(db(), id, { status: 'finished', energyWh: 1 })).toBeNull()
    expect(await finishDeviceBrew(db(), 'мусор', { status: 'finished', energyWh: 1 })).toBeNull()
    const next = uuidv7()
    await startDeviceBrew(db(), { deviceId: device, userId: me, brewId: next, name: 'Ещё', at: t + 2000 })
    await finishDeviceBrew(db(), next, { status: 'finished', energyWh: 10, at: null })
    expect((await ok(brewer, 'GET', `/brews/${next}`))).toMatchObject({ status: 'finished', endedAt: expect.closeTo(now(), -1) })
    expect(await runningDeviceBrew(db(), device)).toBeNull()
  })
})
