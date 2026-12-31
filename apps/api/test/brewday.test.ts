// Варочный день партии: шаги из рецепта партии, текущий шаг по записям «step» и по событиям пивоварни, таймеры шагов,
// к которым перешёл пивовар (что и когда сработает — планировщику), конец дня — дрожжи, «закончить» или полтора суток
// без них; партии с пивоварни — шов для хаба (service/tests/test_brewday.py; journal.py — start_brew, finish_brew,
// update_brew, close_brews); проход таймеров — уведомления в ленте, push и поток SSE (test_step_timers).
import { DAY_SPAN, uuidv7 } from '@hoplab/core'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { brewDayTimers, claimBrewDayReminder, closeStaleDays, nextBrewDayAt, remindBrewDay } from '../src/brews'
import { brewReminders, brews, devices, equipment, events, readings } from '../src/db/schema'
import type { BusMessage } from '../src/events'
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
      { kind: 'step', text: 'Шаг 1', at: expect.closeTo(t0 + 10, 2), step: 1, alert: null, addition: null },
      { kind: 'alert', text: 'Засыпьте солод', at: expect.closeTo(t0 + 20, 2), alert: 'malt', step: null, addition: null },
    ])
    await ok(brewer, 'POST', `/brews/${brew.id}/entries`, { kind: 'mash_temp', value: 64 })     // записанный замер остаётся
    expect((await ok(brewer, 'GET', `/brews/${brew.id}`)).brewDay[2].measures).toEqual(['mash_temp'])
  })

  /** Своя транзакция на отдельном соединении — «хаб пишет», пока планировщик ждёт замок. */
  async function holding(sql: string, params: unknown[]) {
    const client = await db().$client.connect()
    await client.query('begin')
    await client.query(sql, params)
    return { commit: async () => { await client.query('commit'); client.release() } }
  }

  it('закрытие брошенных дней — под замком: замер, пришедший пока ждали, не даёт остановить программу', async () => {
    const { brewer, rid, deps, me } = await setup()
    const { device } = await brewery(me)
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    const started = brew.startedAt - DAY_SPAN - 600                                              // начата 36 ч 10 мин назад
    await db().update(brews).set({ source: 'device', deviceId: device, status: 'running', startedAt: date(started) }).where(eq(brews.id, brew.id))
    // хаб пишет замер партии: его транзакция держит строку партии (внешний ключ), планировщик ждёт её commit
    const hub = await holding('insert into readings (device_id, brew_id, at, temp) values ($1, $2, now(), 66)', [device, brew.id])
    const closing = closeStaleDays(deps, new Date())
    await new Promise(r => setTimeout(r, 200))
    await hub.commit()
    expect(await closing).toEqual([])                                                             // агент жив — не трогаем
    expect((await ok(brewer, 'GET', `/brews/${brew.id}`)).status).toBe('running')
  })

  it('закрытие брошенных дней — под замком: пришедший конец программы не переписывается на «прервана»', async () => {
    const { brewer, rid, deps, me } = await setup()
    const { device } = await brewery(me)
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    const started = brew.startedAt - DAY_SPAN - 600
    await db().update(brews).set({ source: 'device', deviceId: device, status: 'running', startedAt: date(started) }).where(eq(brews.id, brew.id))
    const ended = date(started + 3600)
    const hub = await holding('update brews set status = \'finished\', ended_at = $2, energy_wh = 5000 where id = $1', [brew.id, ended])
    const closing = closeStaleDays(deps, new Date())
    await new Promise(r => setTimeout(r, 200))
    await hub.commit()
    expect(await closing).toEqual([{ brewId: brew.id, userId: me }])                              // брошенный день — да
    const done = await ok(brewer, 'GET', `/brews/${brew.id}`)
    expect(done).toMatchObject({ status: 'finished', energyWh: 5000, phase: 'fermenting' })     // исход программы — прежний
    expect(done.endedAt).toBeCloseTo(ended.getTime() / 1000, 2)
  })

  it('агент пропал после задачи дрожжей: программа через полтора суток всё равно прервана, конец дня — прежний', async () => {
    const { brewer, rid, deps, me } = await setup()
    const { device } = await brewery(me)
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    await db().update(brews).set({ source: 'device', deviceId: device, status: 'running' }).where(eq(brews.id, brew.id))
    const pitch = await ok(brewer, 'POST', `/brews/${brew.id}/entries`, { kind: 'pitch' })     // день позади, программа «идёт»
    expect((await brewer.delete(`/brews/${brew.id}`)).status).toBe(409)
    expect(await closeStaleDays(deps, date(brew.startedAt + DAY_SPAN + 60))).toEqual([{ brewId: brew.id, userId: me }])
    const done = await ok(brewer, 'GET', `/brews/${brew.id}`)
    expect(done).toMatchObject({ status: 'stopped', phase: 'fermenting', fermentStart: pitch.at })
    expect(done.endedAt).toBeCloseTo(brew.startedAt, 2)                                           // замеров не было — в начало
    await ok(brewer, 'DELETE', `/brews/${brew.id}`)                                               // теперь удаляется
  })

  it('напоминание занимается один раз и только пока актуально; уведомление — в той же транзакции', async () => {
    const { brewer, rid, deps } = await setup()
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
    const t0 = now() - 30
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 3, at: t0 })      // пауза 2 мин
    expect(await claimBrewDayReminder(deps, bid, 'step-3', date(t0 + 60))).toBeNull()           // срок не пришёл
    const inside: string[] = []
    const both = await Promise.all([1, 2].map(() => claimBrewDayReminder(deps, bid, 'step-3', date(t0 + 121), async (tx, r, notify) => {
      await tx.select().from(brews).where(eq(brews.id, bid))
      inside.push(`${r.title}:${notify}`)
    })))
    expect(both.filter(Boolean)).toHaveLength(1)                                                  // проход и «сразу после step» — один
    expect(inside).toEqual(['Пауза 1 — 2 мин прошло:true'])
    expect((await db().select().from(brewReminders).where(eq(brewReminders.brewId, bid)))[0]).toMatchObject({ key: 'step-3', silent: false })
    expect(await brewDayTimers(deps, date(t0 + 125))).toEqual([])                                 // занятый — уже не «пора»

    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 4, at: t0 + 130 })  // пивовар перешёл дальше
    expect(await claimBrewDayReminder(deps, bid, 'step-3', date(t0 + 300))).toBeNull()
    const late = await claimBrewDayReminder(deps, bid, 'step-4', date(t0 + 130 + 3 * 3600))      // сервис стоял — молча
    expect(late).toMatchObject({ notify: false, reminder: { key: 'step-4' } })
    const [row] = await db().select().from(brewReminders).where(eq(brewReminders.key, 'step-4'))
    expect(row).toMatchObject({ silent: true, sentAt: date(t0 + 130 + 3 * 3600) })                // отмечено молча
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'pitch' })
    expect(await claimBrewDayReminder(deps, bid, 'step-5', date(t0 + 130 + 600))).toBeNull()    // день позади
    expect(await claimBrewDayReminder(deps, 'мусор', 'step-5', new Date())).toBeNull()
  })
  // test_step_timers: уведомления и push
  it('проход таймеров: в ленте — kind brew, push — «… — «партия»» по настройке, вкладкам — notice; без повторов; опоздание — молча', async () => {
    const { app, brewer, rid, me, pushes } = await setup()
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    const t0 = now() - 30
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 3, at: t0 })      // первая пауза, 2 мин
    const seen: BusMessage[] = []
    const stop = app.deps.events.subscribe(me, { send: m => void seen.push(m), close: () => undefined })
    expect(await remindBrewDay(app.deps, date(t0 + 60))).toBe(0)
    expect(await remindBrewDay(app.deps, date(t0 + 121))).toBe(1)                              // пауза прошла — напомнили
    expect(await remindBrewDay(app.deps, date(t0 + 200))).toBe(0)                              // без повторов
    expect(seen).toEqual([{ type: 'notice', data: {} }])
    stop()
    const [n] = await ok(brewer, 'GET', '/notifications')
    expect(n).toMatchObject({ kind: 'brew', title: 'Пауза 1 — 2 мин прошло', brew: { id: bid, name: shortRecipe.name } })
    expect(n.text).toMatch(/^Дальше — Пауза 2/)
    expect(pushes).toEqual([{ userId: me, note: {
      title: `Пауза 1 — 2 мин прошло — «${shortRecipe.name}»`, body: n.text, tag: `brewday-${bid}`, url: `/brews/${bid}`,
    } }])

    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 7, at: t0 + 300 })  // кипячение 3 мин
    expect(await remindBrewDay(app.deps, date(t0 + 300 + 61))).toBe(1)                         // закладка за 2 мин до конца
    await ok(brewer, 'PUT', '/notifications/settings', { pushBrews: false })
    expect(await remindBrewDay(app.deps, date(t0 + 300 + 185))).toBe(2)                        // за 1 мин и конец кипячения
    const titles = (await ok(brewer, 'GET', '/notifications')).map((x: { title: string }) => x.title)
    expect(titles).toEqual(expect.arrayContaining(['Закладка: Тест-хмель А 10 г', 'Закладка: Тест-хмель Б 5 г', 'Кипячение закончено']))
    expect(pushes).toHaveLength(2)                                                               // push выключен — на сайте есть

    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 4, at: t0 + 600 })  // пауза 2, 2 мин
    expect(await remindBrewDay(app.deps, date(t0 + 600 + 3 * 3600))).toBe(0)                   // сервис стоял — молча
    const silent = await db().select().from(brewReminders).where(eq(brewReminders.key, 'step-4'))
    expect(silent).toMatchObject([{ silent: true }])
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'pitch' })                         // дрожжи — день позади
    expect(await remindBrewDay(app.deps, date(t0 + 3600))).toBe(0)
  })

  it('запись «step» — таймеры этой партии сразу: то, чему уже пора, приходит до ответа', async () => {
    const { brewer, rid, pushes } = await setup()
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 3, at: now() - 150 })  // пауза 2 мин уже прошла
    expect((await ok(brewer, 'GET', '/notifications')).map((x: { title: string }) => x.title)).toEqual(['Пауза 1 — 2 мин прошло'])
    expect(pushes).toHaveLength(1)
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'note', text: 'заметка' })        // не переход — без прохода
    expect(await ok(brewer, 'GET', '/notifications')).toHaveLength(1)
  })

  it('одновременные проходы таймеров — одно уведомление', async () => {
    const { app, brewer, rid, pushes } = await setup()
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    const t0 = now() - 30
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 3, at: t0 })
    const counts = await Promise.all([1, 2, 3].map(() => remindBrewDay(app.deps, date(t0 + 121))))
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1)
    expect(pushes).toHaveLength(1)
    await Promise.all([app.deps.jobs.run('brewday', { now: date(t0 + 125) }), app.deps.jobs.run('brewday', { now: date(t0 + 125), scope: bid })])
    expect(await ok(brewer, 'GET', '/notifications')).toHaveLength(1)
  })

  it('проход таймеров закрывает брошенные дни и говорит вкладкам brew', async () => {
    const { app, brewer, rid, me } = await setup()
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    const seen: BusMessage[] = []
    const stop = app.deps.events.subscribe(me, { send: m => void seen.push(m), close: () => undefined })
    await app.deps.jobs.run('brewday', { now: date(brew.startedAt + DAY_SPAN + 60), scope: brew.id })   // только партия — дни не закрывает
    expect((await ok(brewer, 'GET', `/brews/${brew.id}`)).phase).toBe('brewday')
    await app.deps.jobs.run('brewday', { now: date(brew.startedAt + DAY_SPAN + 60) })
    expect(seen).toEqual([{ type: 'brew', data: { id: brew.id } }])
    stop()
    expect((await ok(brewer, 'GET', `/brews/${brew.id}`)).phase).toBe('fermenting')
  })
})
