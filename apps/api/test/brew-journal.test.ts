// Партии с пивоварни — BrewJournal хаба (brews/device, deviceBrews): что журнал пивоварни делает с партиями внутри
// своей транзакции (service/app/brewery/journal.py: start_brew, finish_brew, update_brew, close_brews, event; hub.py:
// _brew), и гонки HTTP-переходов партии с хабом — под одним замком строки партии.
import { uuidv7 } from '@hoplab/core'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import type { DeviceRef } from '../src/brewery'
import { deviceBrews } from '../src/brews'
import type { Tx } from '../src/db'
import { brews, devices, equipment, events } from '../src/db/schema'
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

const started = (id: string, extra: Record<string, unknown> = {}) =>
  ({ type: 'brewStarted' as const, seq: 1, id, at: now(), name: 'Варка', ...extra })

describeDb('партии с пивоварни (BrewJournal)', () => {
  const db = useTestDb()
  const inTx = <T>(fn: (tx: Tx) => Promise<T>) => db().transaction(fn)

  async function setup() {
    const p = await people(db())
    const brewer = p.second
    const me = (await ok(brewer, 'GET', '/auth/me')).id as string
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id as string
    const [d] = await db().insert(devices).values({ userId: me, tuyaId: 'tuya-1', name: 'Easy Brew' }).returning()
    const [eq] = await db().insert(equipment).values({
      userId: me, name: 'Easy Brew', kind: 'easybrew', deviceId: d!.id, volume: 30, efficiency: 75, evaporation: 3.5,
    }).returning()
    const device: DeviceRef = { id: d!.id, userId: me, agentId: uuidv7() }
    return { ...p, brewer, me, rid, device, eid: eq!.id }
  }

  it('программа от «Сварить» идёт в партию — в одной транзакции с событием; повтор не задваивает; brewOf — только своё', async () => {
    const { brewer, rid, me, device, eid, client } = await setup()
    const brew = await ok(brewer, 'POST', '/brews', { recipeId: rid, equipmentId: eid, watts: [2500, 1500, 1000, 2500] })
    const program = { name: shortRecipe.name, id: rid, brewId: brew.id, steps: [{ temp: 30, minutes: 2, watts: 2500, additions: [], boil: false, name: null }] }
    const t = now()
    const changes = await inTx(async (tx) => {
      const out = await deviceBrews.started(tx, device, started(brew.id, { recipeId: rid, recipe: program, at: t }))
      const bid = await deviceBrews.brewOf(tx, device, brew.id)
      await tx.insert(events).values({ deviceId: device.id, brewId: bid, at: date(t + 5), kind: 'step', text: 'Шаг 1', data: { step: 1 } })
      return [...out, ...await deviceBrews.eventWritten(tx, device, bid!, { kind: 'step', text: 'Шаг 1', at: t + 5, step: 1 })]
    })
    expect(changes).toEqual([{ userId: me, brewId: brew.id }, { userId: me, brewId: brew.id }])
    const got = await ok(brewer, 'GET', `/brews/${brew.id}`)
    expect(got).toMatchObject({ manual: false, status: 'running', recipe: program, equipment: { id: eid }, name: shortRecipe.name })
    expect(got.startedAt).toBeCloseTo(t, 2)
    expect(got.snapshot.mash[0].watts).toBe(2500)                                                 // рецепт партии — от «Сварить»
    expect(got.currentStep).toBe(1)                                                               // шаг 1 программы — нагрев

    expect(await inTx(tx => deviceBrews.started(tx, device, started(brew.id, { at: t + 60 })))).toEqual([])   // повтор
    const other = client()
    await other.signup('other@test.local')
    const foreign = (await ok(other, 'POST', '/brews', { recipeId: (await ok(other, 'POST', '/recipes', shortRecipe)).id })).id
    expect(await inTx(tx => deviceBrews.started(tx, device, started(foreign)))).toEqual([])       // чужую не подхватываем
    expect((await ok(other, 'GET', `/brews/${foreign}`)).manual).toBe(true)
    expect(await inTx(tx => deviceBrews.brewOf(tx, device, foreign))).toBeNull()                  // и её показания — без партии
    expect(await inTx(tx => deviceBrews.brewOf(tx, device, 'мусор'))).toBeNull()
    expect(await inTx(tx => deviceBrews.brewOf(tx, device, null))).toBeNull()
    expect(await inTx(tx => deviceBrews.started(tx, device, started('мусор')))).toEqual([])
  })

  it('закрытый день, удалённая партия «Сварить», другая пивоварня — не подхватываются и не воскресают', async () => {
    const { brewer, rid, me, device } = await setup()
    const finished = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
    await ok(brewer, 'POST', `/brews/${finished}/finish`)                                         // день позади
    expect(await inTx(tx => deviceBrews.started(tx, device, started(finished, { recipe: { brewId: finished, steps: [] } })))).toEqual([])
    expect(await ok(brewer, 'GET', `/brews/${finished}`)).toMatchObject({ manual: true, status: 'finished' })

    const deleted = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
    await ok(brewer, 'DELETE', `/brews/${deleted}`)
    expect(await inTx(tx => deviceBrews.started(tx, device, started(deleted, { recipe: { brewId: deleted, steps: [] } })))).toEqual([])
    expect((await brewer.get(`/brews/${deleted}`)).status).toBe(404)                              // без журнала и снимка — не заводим

    const [d2] = await db().insert(devices).values({ userId: me, tuyaId: 'tuya-2', name: 'Вторая' }).returning()
    const second: DeviceRef = { id: d2!.id, userId: me, agentId: uuidv7() }
    const onFirst = uuidv7()
    await inTx(tx => deviceBrews.started(tx, device, started(onFirst)))
    expect(await inTx(tx => deviceBrews.started(tx, second, started(onFirst)))).toEqual([])      // уже на первой
    expect(await inTx(tx => deviceBrews.brewOf(tx, second, onFirst))).toBeNull()
    expect(await inTx(tx => deviceBrews.finished(tx, second, { type: 'brewFinished', seq: 2, id: onFirst, status: 'finished' }))).toEqual([])
    expect(await inTx(tx => deviceBrews.updated(tx, second, { type: 'brewUpdated', seq: 3, id: onFirst, energyWh: 99 }))).toEqual([])
    expect((await ok(brewer, 'GET', `/brews/${onFirst}`))).toMatchObject({ status: 'running', energyWh: 0 })
  })

  it('автономный запуск: рецепт свой или опубликованный — под оборудование пивоварни; чужой личный не привязывается', async () => {
    const { brewer, owner, me, rid, device } = await setup()
    const published = (await ok(owner, 'POST', '/recipes', { ...shortRecipe, name: 'Опубликованный', batch: { volume: 20, efficiency: 70 },
      fermentables: [{ name: 'Пилснер', amount: 4 }], yeasts: [{ name: 'US-05', attenuation: 80 }] })).id
    await ok(owner, 'PUT', `/recipes/${published}/visibility`, { visibility: 'public' })
    const hidden = (await ok(owner, 'POST', '/recipes', { ...shortRecipe, name: 'Личный автора' })).id
    const t = now() - 600

    const a = uuidv7()
    expect(await inTx(tx => deviceBrews.started(tx, device, started(a, { name: 'Опубликованный', recipeId: published, recipe: {}, at: t }))))
      .toEqual([{ userId: me, brewId: a }])
    const brewA = await ok(brewer, 'GET', `/brews/${a}`)
    expect(brewA).toMatchObject({ recipeId: published, manual: false, status: 'running', recipe: null })   // пустая программа — нет
    expect(brewA.snapshot.batch).toEqual({ volume: 30, efficiency: 75, evaporation: 3.5 })      // под оборудование пивоварни
    expect(brewA.snapshot.fermentables[0].amount).toBeCloseTo(4 * 30 / 20 * 70 / 75, 3)
    expect(brewA.plan.volume).toBe(30)
    expect(brewA.brewDay[2].measures).toEqual([])                                                 // затор меряет пивоварня

    const b = uuidv7()
    await inTx(tx => deviceBrews.started(tx, device, started(b, { name: 'Чужой личный', recipeId: hidden, at: t + 60 })))
    expect(await ok(brewer, 'GET', `/brews/${b}`)).toMatchObject({ recipeId: null, snapshot: null, plan: null, brewDay: [] })
    const c = uuidv7()
    await inTx(tx => deviceBrews.started(tx, device, started(c, { name: null, recipeId: rid, at: t + 120 })))
    expect(await ok(brewer, 'GET', `/brews/${c}`)).toMatchObject({ recipeId: rid, name: 'Варка' })

    // hello: агент ведёт только c — остальные идущие прерваны; конец дня не трогается
    const closed = await inTx(tx => deviceBrews.closeUnknown(tx, device, new Set([c, 'мусор']), date(t + 300)))
    expect(closed.map(x => x.brewId).toSorted()).toEqual([a, b].toSorted())
    expect(await ok(brewer, 'GET', `/brews/${a}`)).toMatchObject({ status: 'stopped', endedAt: expect.closeTo(t + 300, 2), phase: 'brewday' })
    expect(await inTx(tx => deviceBrews.closeUnknown(tx, device, new Set(), new Date()))).toEqual([{ brewId: c, userId: me }])
    expect(await inTx(tx => deviceBrews.closeUnknown(tx, device, new Set(), new Date()))).toEqual([])    // повтор — ничего
  })

  it('расход и конец программы — у своей партии; повтор безопасен; запоздалые показания — в завершённую партию', async () => {
    const { brewer, me, device } = await setup()
    const id = uuidv7()
    const t = now() - 3600
    await inTx(tx => deviceBrews.started(tx, device, started(id, { at: t })))
    expect(await inTx(tx => deviceBrews.updated(tx, device, { type: 'brewUpdated', seq: 2, id, energyWh: 1234.5 }))).toEqual([{ userId: me, brewId: id }])
    expect(await inTx(tx => deviceBrews.updated(tx, device, { type: 'brewUpdated', seq: 2, id: 'мусор', energyWh: 1 }))).toEqual([])
    expect((await ok(brewer, 'GET', `/brews/${id}`)).energyWh).toBe(1234.5)
    const end = { type: 'brewFinished' as const, seq: 3, id, status: 'странный', energyWh: 2000, at: t + 1800 }
    expect(await inTx(tx => deviceBrews.finished(tx, device, end))).toEqual([{ userId: me, brewId: id }])
    const done = await ok(brewer, 'GET', `/brews/${id}`)
    expect(done).toMatchObject({ status: 'stopped', energyWh: 2000, endedAt: expect.closeTo(t + 1800, 2), phase: 'brewday' })   // конец программы — не конец дня
    expect(await inTx(tx => deviceBrews.finished(tx, device, { ...end, status: 'finished' }))).toEqual([])   // повтор
    expect(await inTx(tx => deviceBrews.brewOf(tx, device, id))).toBe(id)                        // завершённая — всё ещё её
    const next = uuidv7()
    await inTx(tx => deviceBrews.started(tx, device, started(next, { at: t + 2000 })))
    await inTx(tx => deviceBrews.finished(tx, device, { type: 'brewFinished', seq: 4, id: next, status: 'finished', energyWh: null, at: null }))
    expect(await ok(brewer, 'GET', `/brews/${next}`)).toMatchObject({ status: 'finished', energyWh: 0, endedAt: expect.closeTo(now(), -1) })
  })

  it('два старта с одним новым id одновременно — одна партия, без ошибки', async () => {
    const { me, device } = await setup()
    const id = uuidv7()
    const results = await Promise.all([1, 2].map(() => inTx(tx => deviceBrews.started(tx, device, started(id)))))
    expect(results.flat()).toEqual([{ userId: me, brewId: id }])
    expect(await db().select().from(brews).where(eq(brews.id, id))).toHaveLength(1)
  })

  /** Транзакция хаба на отдельном соединении: запускает программу партии и держит замок, пока не скажут. */
  async function hubStarts(device: DeviceRef, id: string) {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let ready!: () => void
    const locked = new Promise<void>((resolve) => {
      ready = resolve
    })
    const done = inTx(async (tx) => {
      await deviceBrews.started(tx, device, started(id))
      ready()
      await held
    })
    await locked
    return { commit: async () => {
      release()
      await done
    } }
  }

  it('гонка: программа запущена, пока шло удаление, «закончить» или «вылито», — переход видит её и отказывает (409)', async () => {
    const { brewer, rid, device } = await setup()
    for (const action of ['delete', 'finish', 'dumped'] as const) {
      const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id
      const hub = await hubStarts(device, bid)
      const request = action === 'delete'
        ? brewer.delete(`/brews/${bid}`)
        : action === 'finish' ? brewer.post(`/brews/${bid}/finish`) : brewer.post(`/brews/${bid}/entries`, { kind: 'dumped' })
      await new Promise(r => setTimeout(r, 150))
      await hub.commit()
      const res = await request
      expect(res.status, action).toBe(409)
      expect(await ok(brewer, 'GET', `/brews/${bid}`)).toMatchObject({ status: 'running', manual: false, entries: [] })
      await db().update(brews).set({ status: 'stopped' }).where(eq(brews.id, bid))
    }
  })
})
