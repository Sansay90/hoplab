// Оборудование пивовара: каталог видов, варочные системы (основная — одна) и всё прочее со своими параметрами,
// правка, удаление, чужое не видно, пивоварня агента — оборудованием (service/tests/test_equipment.py).
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { attachDevice, controlledDevice, mainEquipment, ownEquipment } from '../src/equipment'
import { brews, devices, equipment, users } from '../src/db/schema'
import { NotFound } from '../src/errors'
import { describeDb, useTestDb } from './db'
import { createClient, makeApp } from './helpers'
import type { Client } from './helpers'

const POT = { name: 'Кастрюля 20 л', volume: 15, efficiency: 70, evaporation: 2.5, kettle: 20 }
const MISSING = '0198a1b2-0000-7000-8000-000000000000'

describeDb('оборудование', () => {
  const db = useTestDb()

  async function setup() {
    const app = await makeApp({}, db())
    async function brewer(email = 'brewer@test.local') {
      const c = createClient(app)
      const res = await c.signup(email)
      expect(res.status).toBe(200)
      return { c, id: res.body.id as string }
    }
    return { app, brewer }
  }

  /** Тело ответа успешного запроса. */
  async function ok(c: Client, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) {
    const res = await c.request(method, url, body)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body
  }

  it('система: первая — основная, основная одна, правка, перестановка', async () => {
    const { brewer } = await setup()
    const { c } = await brewer()
    const pot = await ok(c, 'POST', '/equipment', POT)
    expect(pot).toMatchObject({ kind: 'manual', main: true, connected: false, kettle: 20 })   // первое — основное
    const kettle = await ok(c, 'POST', '/equipment', { name: 'Котёл 50 л', volume: 40 })
    expect(kettle).toMatchObject({ main: false, efficiency: 75, evaporation: 3, kettle: null })

    expect((await c.post('/equipment', { ...POT, name: '  ' })).status).toBe(400)
    for (const bad of [{ efficiency: 0 }, { volume: 0.1 }, { efficiency: 83.5 }, { props: { pressure: 1 } }]) {
      expect((await c.post('/equipment', { ...POT, ...bad })).status).toBe(400)          // пределы и точность — по каталогу
    }

    await ok(c, 'PUT', `/equipment/${kettle.id}/main`)
    const list = await ok(c, 'GET', '/equipment')
    expect(list.map((e: { name: string; main: boolean }) => [e.name, e.main])).toEqual([['Котёл 50 л', true], ['Кастрюля 20 л', false]])
    const edited = await ok(c, 'PUT', `/equipment/${pot.id}`, { ...POT, name: 'Кастрюля 25 л', volume: 18 })
    expect(edited).toMatchObject({ name: 'Кастрюля 25 л', volume: 18, kind: 'manual', main: false })

    await ok(c, 'DELETE', `/equipment/${kettle.id}`)                                     // основное ушло — основным другое
    const left = await ok(c, 'GET', '/equipment')
    expect(left).toHaveLength(1)
    expect(left[0]).toMatchObject({ id: pot.id, main: true })
  })

  it('чужое не видно: список пуст, правка, основное и удаление — 404', async () => {
    const { brewer } = await setup()
    const { c } = await brewer()
    const { c: other } = await brewer('other@test.local')
    const pot = await ok(c, 'POST', '/equipment', POT)
    expect(await ok(other, 'GET', '/equipment')).toEqual([])
    expect((await other.put(`/equipment/${pot.id}/main`)).status).toBe(404)
    expect((await other.put(`/equipment/${pot.id}`, POT)).status).toBe(404)
    expect((await other.delete(`/equipment/${pot.id}`)).status).toBe(404)
    expect((await other.put(`/equipment/${pot.id}/main`)).body).toEqual({ detail: 'оборудование не найдено' })
    expect(await ok(c, 'GET', '/equipment')).toHaveLength(1)                              // у владельца всё на месте
  })

  it('гость: всё, кроме каталога, — 401', async () => {
    const { app, brewer } = await setup()
    const { c } = await brewer()
    const pot = await ok(c, 'POST', '/equipment', POT)
    const guest = createClient(app)
    expect((await guest.get('/equipment')).status).toBe(401)
    expect((await guest.post('/equipment', POT)).status).toBe(401)
    expect((await guest.put(`/equipment/${pot.id}`, POT)).status).toBe(401)
    expect((await guest.put(`/equipment/${pot.id}/main`)).status).toBe(401)
    expect((await guest.delete(`/equipment/${pot.id}`)).status).toBe(401)
    expect((await guest.post('/equipment', { name: '' })).body).toEqual({ detail: 'войдите' })   // 401 раньше проверки тела
    const catalog = await guest.get('/equipment/kinds')                                    // каталог открыт всем
    expect(catalog.status).toBe(200)
    expect(catalog.body.length).toBeGreaterThan(0)
  })

  it('мусорный id в адресе — 404, а не 500; неизвестный вид — 422', async () => {
    const { brewer } = await setup()
    const { c } = await brewer()
    for (const id of ['abc', '123', MISSING]) {
      expect((await c.put(`/equipment/${id}`, POT)).status).toBe(404)
      expect((await c.put(`/equipment/${id}/main`)).status).toBe(404)
      expect((await c.delete(`/equipment/${id}`)).status).toBe(404)
    }
    expect((await c.post('/equipment', { name: 'Бак', kind: 'spaceship' })).status).toBe(422)
    expect((await c.post('/equipment', { name: 'x'.repeat(61) })).status).toBe(422)       // длину ловит схема
    expect((await c.post('/equipment', { name: 'Бак', notes: 'x'.repeat(2001) })).status).toBe(422)
  })

  it('каталог и параметры: у прочего свои props, без цифр варочной системы, основным не бывает', async () => {
    const { brewer } = await setup()
    const { c } = await brewer()
    const kinds = Object.fromEntries((await ok(c, 'GET', '/equipment/kinds'))
      .flatMap((cat: { kinds: { id: string; system: boolean; fields: { key: string }[] }[] }) => cat.kinds.map(k => [k.id, k])))
    for (const id of ['manual', 'easybrew', 'fermenter', 'keg', 'mill', 'refractometer']) expect(kinds).toHaveProperty(id)
    expect([kinds.manual.system, kinds.fermenter.system]).toEqual([true, false])
    expect(kinds.fermenter.fields.map((f: { key: string }) => f.key)).toEqual(['volume', 'pressure', 'cooling'])

    const pot = await ok(c, 'POST', '/equipment', POT)
    const tank = { name: 'ЦКТ 32 л', kind: 'fermenter', notes: '  с поплавком  ', props: { volume: 32, pressure: 1, cooling: 'jacket', x: null } }
    expect((await c.post('/equipment', { ...tank, volume: 30 })).status).toBe(400)      // у ферментера объём — в props
    const made = await ok(c, 'POST', '/equipment', tank)
    expect(made).toMatchObject({ category: 'ferment', system: false, main: false, notes: 'с поплавком' })
    expect(made.props).toEqual({ volume: 32, pressure: 1, cooling: 'jacket' })
    expect([made.volume, made.efficiency, made.evaporation]).toEqual([null, null, null])   // не система
    expect(pot).toMatchObject({ props: {}, system: true, category: 'brew' })

    const bad = [{ pressure: 9 }, { cooling: 'ice' }, { wheels: 4 }, { pressure: 'high' }, { pressure: 1.25 }]
    for (const props of bad) expect((await c.post('/equipment', { name: 'Бак', kind: 'fermenter', props })).status).toBe(400)
    expect((await c.post('/equipment', { name: 'Кегератор', kind: 'kegerator', props: { taps: 2.5 } })).status).toBe(400)
    const mill = await ok(c, 'POST', '/equipment', { name: 'Мельница', kind: 'mill', props: { gap_min: 0.5, gap_max: 1.8 } })
    expect(mill.props).toEqual({ gap_min: 0.5, gap_max: 1.8 })
    const inverted = await c.post('/equipment', { name: 'Мельница', kind: 'mill', props: { gap_min: 1.8, gap_max: 0.5 } })
    expect(inverted.status).toBe(400)                                                     // «от» больше «до»
    const refr = await ok(c, 'POST', '/equipment', { name: 'Рефрактометр', kind: 'refractometer', props: { atc: true } })
    expect(refr.props).toEqual({ atc: true })
    const notMain = await c.put(`/equipment/${made.id}/main`)
    expect([notMain.status, notMain.body]).toEqual([400, { detail: 'основной бывает только варочная система: на ней варят' }])
    const edited = await ok(c, 'PUT', `/equipment/${made.id}`, { name: 'ЦКТ', props: { volume: 30 }, notes: '' })
    expect(edited).toMatchObject({ props: { volume: 30 }, notes: null, kind: 'fermenter' })

    // основную удалили — основной становится система, а не первое попавшееся
    const kettle = await ok(c, 'POST', '/equipment', { name: 'Котёл', volume: 40 })
    await ok(c, 'DELETE', `/equipment/${pot.id}`)
    const mains = (await ok(c, 'GET', '/equipment')).filter((e: { main: boolean }) => e.main)
    expect(mains.map((e: { id: string }) => e.id)).toEqual([kettle.id])

    // у пользователя осталось четыре записи: ЦКТ, мельница, рефрактометр и котёл — добираем до 100
    for (let i = 0; i < 96; i++) await ok(c, 'POST', '/equipment', { name: `Кег ${i}`, kind: 'keg' })
    const full = await c.post('/equipment', POT)
    expect([full.status, full.body]).toEqual([409, { detail: 'оборудования уже 100 — удалите ненужное' }])   // не больше 100
  })

  it('вида уже нет в каталоге — список не падает: «Другое», а правка — 400', async () => {
    const { brewer } = await setup()
    const { c } = await brewer()
    const tank = await ok(c, 'POST', '/equipment', { name: 'Бак', kind: 'fermenter', props: { volume: 30 } })
    await db().update(equipment).set({ kind: 'spaceship' }).where(eq(equipment.id, tank.id))
    const [e] = await ok(c, 'GET', '/equipment')
    expect(e).toMatchObject({ kind: 'spaceship', category: 'other', system: false, props: { volume: 30 } })
    expect((await c.put(`/equipment/${tank.id}`, { name: 'Бак 2' })).status).toBe(400)
  })

  it('основная система одна — это держит и база: вторая не запишется даже мимо кода', async () => {
    const { brewer } = await setup()
    const { c } = await brewer()
    await ok(c, 'POST', '/equipment', POT)
    const second = await ok(c, 'POST', '/equipment', { name: 'Котёл' })
    await expect(db().update(equipment).set({ main: true }).where(eq(equipment.id, second.id))).rejects.toThrow()
  })

  it('пивоварня агента — оборудованием: заранее добавленная Easy Brew получает её, иначе заводится новая', async () => {
    const { brewer } = await setup()
    const { c, id: userId } = await brewer()
    const planned = await ok(c, 'POST', '/equipment', { name: 'Моя Easy Brew', kind: 'easybrew', volume: 30 })
    expect(planned).toMatchObject({ connected: false, main: true })
    const [device] = await db().insert(devices).values({ userId, tuyaId: 'tuya-1', name: 'Easy Brew' }).returning()
    await attachDevice({ db: db() }, device!)
    const [e] = await ok(c, 'GET', '/equipment')                                          // то же оборудование, а не второе
    expect(e).toMatchObject({ id: planned.id, connected: true, controlled: true, name: 'Моя Easy Brew' })
    expect(planned.controlled).toBe(false)

    // пивоварня без заготовки — новое оборудование со средними цифрами; основной уже есть — не основное
    const [another] = await db().insert(devices).values({ userId, tuyaId: 'tuya-2', name: '' }).returning()
    await attachDevice({ db: db() }, another!)
    const list = await ok(c, 'GET', '/equipment')
    expect(list).toHaveLength(2)
    expect(list[1]).toMatchObject({ name: 'Easy Brew', kind: 'easybrew', main: false, connected: true, efficiency: 75, evaporation: 3 })
    expect(list[1].controlled).toBe(true)                                                 // управляют последней заведённой
    expect(list[0].controlled).toBe(false)
    const busy = await c.delete(`/equipment/${list[0].id}`)
    expect([busy.status, busy.body]).toEqual([409, { detail: 'пивоварня подключена к сайту — сначала отвяжите её' }])
    expect(await controlledDevice({ db: db() }, userId)).toBe(another!.id)
  })

  it('первая пивоварня без заготовки становится основной', async () => {
    const { brewer } = await setup()
    const { c, id: userId } = await brewer()
    const [device] = await db().insert(devices).values({ userId, tuyaId: 'tuya-1', name: 'Варочная' }).returning()
    await attachDevice({ db: db() }, device!)
    expect(await ok(c, 'GET', '/equipment')).toMatchObject([{ name: 'Варочная', main: true, connected: true }])
  })

  it('для партий: своё оборудование по id, основная система; чужое и мусорный id — NotFound', async () => {
    const { brewer } = await setup()
    const { c, id: userId } = await brewer()
    const { c: other, id: otherId } = await brewer('other@test.local')
    const pot = await ok(c, 'POST', '/equipment', POT)
    const kettle = await ok(c, 'POST', '/equipment', { name: 'Котёл 50 л' })
    const foreign = await ok(other, 'POST', '/equipment', POT)
    const viewer = (await db().select().from(users).where(eq(users.id, userId)))[0]!
    const mine = { ...viewer, hasAvatar: false }
    const deps = { db: db() }
    expect((await ownEquipment(deps, mine, kettle.id)).name).toBe('Котёл 50 л')
    expect((await mainEquipment(deps, userId))?.id).toBe(pot.id)
    expect((await mainEquipment(deps, otherId))?.id).toBe(foreign.id)
    await expect(ownEquipment(deps, mine, foreign.id)).rejects.toThrow(NotFound)
    await expect(ownEquipment(deps, mine, 'мусор')).rejects.toThrow('оборудование не найдено')
    const keg = await ok(c, 'POST', '/equipment', { name: 'Кег', kind: 'keg' })
    expect((await ownEquipment(deps, mine, keg.id)).kind).toBe('keg')                      // «варят на системе» — забота партий
  })

  it('мощность ТЭНа последней партии — в списке, только у пивоварен с ТЭНом', async () => {
    const { brewer } = await setup()
    const { c, id: userId } = await brewer()
    const eb = await ok(c, 'POST', '/equipment', { name: 'Easy Brew', kind: 'easybrew', volume: 30 })
    const pot = await ok(c, 'POST', '/equipment', POT)
    const day = (n: number) => new Date(Date.UTC(2026, 0, n))
    const run = (equipmentId: string, startedAt: Date, batchRecipe: Record<string, unknown> | null) =>
      db().insert(brews).values({ userId, equipmentId, name: 'Варка', startedAt, batchRecipe })
    await run(eb.id, day(1), { mash: [{ temp: 66, minutes: 60, watts: 1500 }], boil: { minutes: 60, watts: 2000 } })
    await run(eb.id, day(2), { mash: [{ temp: 66, minutes: 60, watts: 1800 }, { temp: 78, minutes: 10, watts: 1900 }], boil: { minutes: 60, watts: 2400 }, heat: { watts: 2300 } })
    await run(eb.id, day(3), { mash: [{ temp: 66, minutes: 60 }], boil: { minutes: 60 } })     // без мощности — пропускаем
    await run(eb.id, day(4), null)
    await run(pot.id, day(5), { mash: [{ temp: 66, minutes: 60, watts: 1000 }] })              // кастрюля: ТЭНа нет
    const list = await ok(c, 'GET', '/equipment')
    const byId = Object.fromEntries(list.map((e: { id: string }) => [e.id, e]))
    expect(byId[eb.id].watts).toEqual({ mash: [1800, 1900], boil: 2400, heat: 2300 })
    expect(byId[pot.id].watts).toBeNull()
  })

  it('удаление оборудования не трогает партии: у них equipmentId сбрасывается', async () => {
    const { brewer } = await setup()
    const { c, id: userId } = await brewer()
    const pot = await ok(c, 'POST', '/equipment', POT)
    const [brew] = await db().insert(brews).values({ userId, equipmentId: pot.id, name: 'Варка' }).returning()
    await ok(c, 'DELETE', `/equipment/${pot.id}`)
    expect((await db().select().from(brews).where(eq(brews.id, brew!.id)))[0]?.equipmentId).toBeNull()
  })
})
