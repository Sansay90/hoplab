// Журнал варок: «Сварить» по своему или опубликованному рецепту, рецепт партии под оборудование и план по нему,
// записи (замеры, вехи, заметки) и итог по ним, день варки и фаза, удаление; «сварили N раз» — от пивовара не больше
// одной варки в день (service/tests/test_logbook.py, test_equipment.py::test_brew_on_equipment, часть
// test_brewery.py::test_batch_power без пивоварни).
import { DEFAULT_LIMITS, ENTRY_KINDS } from '@hoplab/core'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import type { Viewer } from '../src/auth'
import { batchForUpload } from '../src/brews'
import { BREW_ENTRY_KINDS, brews, devices, equipment, readings } from '../src/db/schema'
import { describeDb, useTestDb } from './db'
import type { Client } from './helpers'
import { people, shortRecipe } from './recipe'

const DAY = 86400
const now = () => Date.now() / 1000

/** Рецепт с засыпью и дрожжами — у него есть показатели, значит и план варки. */
const fullRecipe = {
  ...shortRecipe,
  batch: { volume: 25, efficiency: 75 },
  fermentables: [{ name: 'Пилснер', amount: 5, ebc: 3.5 }],
  yeasts: [{ name: 'US-05', attenuation: 80 }],
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** Тело ответа успешного запроса. */
async function ok(c: Client, method: Method, url: string, body?: unknown) {
  const res = await c.request(method, url, body)
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(200)
  return res.body
}

const total = async (c: Client, rid: string) => (await ok(c, 'GET', `/recipes/${rid}`)).meta.brewsTotal as number
const ids = (list: { id: string }[]) => list.map(b => b.id)

it('виды записей журнала в core и ограничение базы — одни', () => {
  expect([...ENTRY_KINDS]).toEqual([...BREW_ENTRY_KINDS])
})

describeDb('журнал варок', () => {
  const db = useTestDb()

  /** author — администратор с подтверждённой почтой (может публиковать), reader — пользователь; published — рецепт
   *  автора, опубликованный. */
  async function setup() {
    const p = await people(db())
    const author = p.owner
    const reader = p.second
    const published = (await ok(author, 'POST', '/recipes', fullRecipe)).id as string
    await ok(author, 'PUT', `/recipes/${published}/visibility`, { visibility: 'public' })
    return { ...p, author, reader, published }
  }

  it('«Сварить» без пивоварни: по опубликованному рецепту, план по рецепту партии, видит только сам', async () => {
    const { author, reader, guest, published: rid } = await setup()
    expect((await guest.post('/brews', { recipeId: rid })).status).toBe(401)
    const own = (await ok(author, 'POST', '/recipes', { name: 'Личный' })).id
    expect((await reader.post('/brews', { recipeId: own })).status).toBe(404)                    // чужой личный не виден
    expect((await reader.post('/brews', { recipeId: own })).body).toEqual({ detail: 'рецепт не найден' })

    const brew = await ok(reader, 'POST', '/brews', { recipeId: rid })
    const targets = (await ok(author, 'GET', `/recipes/${rid}`)).targets
    expect(brew).toMatchObject({ manual: true, recipeId: rid, recipe: null, equipment: null, name: fullRecipe.name, energyWh: 0 })
    expect(brew.plan.og).toBeCloseTo(targets.og, 6)
    expect(brew.plan.volume).toBe(25)
    expect(brew.snapshot.batch).toEqual({ volume: 25, efficiency: 75, evaporation: null })     // без оборудования
    expect(brew.snapshot.fermentables[0].amount).toBe(5)
    expect(brew.entries).toEqual([])
    expect(brew.events).toEqual([])
    expect(await ok(reader, 'GET', `/brews/${brew.id}/readings`)).toEqual([])
    expect(brew.fermentStart).toBeNull()                         // ни плана брожения, ни задачи дрожжей — брожения не видно
    expect(ids(await ok(reader, 'GET', `/brews?recipe=${rid}`))).toEqual([brew.id])
    expect(await ok(reader, 'GET', '/brews?recipe=не-id')).toEqual([])
    expect(await ok(author, 'GET', '/brews')).toEqual([])
    expect((await author.get(`/brews/${brew.id}`)).status).toBe(404)                            // видит только сам
    expect((await author.get(`/brews/${brew.id}`)).body).toEqual({ detail: 'варка не найдена' })
    expect((await reader.get('/brews/мусор')).status).toBe(404)
    expect((await guest.get('/brews')).status).toBe(401)
    expect(await total(reader, rid)).toBe(0)                                                    // сварена — когда разлита
  })

  it('рецепт партии — под объём и эффективность оборудования; правка оригинала партию не трогает', async () => {
    const { author, reader, published } = await setup()
    await ok(reader, 'POST', '/equipment', { name: 'Кастрюля', volume: 12.5, efficiency: 60 })
    const original = (await ok(author, 'GET', `/recipes/${published}`)).targets
    const brew = await ok(reader, 'POST', '/brews', { recipeId: published })
    const snapshot = brew.snapshot
    expect(snapshot.batch).toEqual({ volume: 12.5, efficiency: 60, evaporation: 3 })            // испарение — на воду
    expect(snapshot.fermentables[0].amount).toBeCloseTo(5 * 0.5 * 75 / 60, 3)                   // по объёму и эффективности
    expect(snapshot.targets.og).toBeCloseTo(original.og, 3)
    expect(brew.plan).toMatchObject({ volume: 12.5, efficiency: 60 })
    expect(brew.plan.og).toBeCloseTo(snapshot.targets.og, 9)
    expect(brew.equipment).toMatchObject({ name: 'Кастрюля' })

    await ok(author, 'PUT', `/recipes/${published}`, { ...fullRecipe, name: 'Переименован' })
    expect((await ok(reader, 'GET', `/brews/${brew.id}`)).snapshot.name).toBe(fullRecipe.name)
  })

  it('на оборудовании: основное по умолчанию, выбранное, раз и навсегда; чужое — 404, не система — 400', async () => {
    const { reader: brewer, client } = await setup()
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const pot = await ok(brewer, 'POST', '/equipment', { name: 'Кастрюля 20 л', volume: 15, efficiency: 70, evaporation: 2.5, kettle: 20 })
    const kettle = await ok(brewer, 'POST', '/equipment', { name: 'Котёл 50 л' })
    expect((await ok(brewer, 'POST', '/brews', { recipeId: rid })).equipment).toEqual({ id: pot.id, name: 'Кастрюля 20 л' })
    const onKettle = await ok(brewer, 'POST', '/brews', { recipeId: rid, equipmentId: kettle.id })
    expect(onKettle.equipment.name).toBe('Котёл 50 л')
    // сменить нельзя: такого маршрута нет (у FastAPI — 405, у Fastify — 404)
    expect((await brewer.patch(`/brews/${onKettle.id}`, { equipmentId: pot.id })).status).toBe(404)

    const other = client()
    await other.signup('other@test.local')
    const foreign = await ok(other, 'POST', '/equipment', { name: 'Чужая кастрюля' })
    expect((await brewer.post('/brews', { recipeId: rid, equipmentId: foreign.id })).status).toBe(404)
    const keg = await ok(brewer, 'POST', '/equipment', { name: 'Кег', kind: 'keg' })
    const res = await brewer.post('/brews', { recipeId: rid, equipmentId: keg.id })
    expect(res.status).toBe(400)                                                               // варят на системе
    expect(res.body.detail).toBe('варят на варочной системе — кастрюле, котле или пивоварне')

    await db().update(equipment).set({ main: false }).where(eq(equipment.id, pot.id))
    expect((await ok(brewer, 'POST', '/brews', { recipeId: rid })).equipment).toBeNull()        // основного нет — как есть
  })

  it('мощность ТЭНа — у партии на пивоварне: на шагах варочного дня и в списке оборудования; память программы', async () => {
    const { reader: brewer } = await setup()
    const rid = (await ok(brewer, 'POST', '/recipes', shortRecipe)).id
    const eb = await ok(brewer, 'POST', '/equipment', { name: 'Easy Brew', kind: 'easybrew', volume: 30, efficiency: 75 })
    const batch = await ok(brewer, 'POST', '/brews', { recipeId: rid, watts: [1500, 1500, 2000, 2400] })
    expect(batch.snapshot.mash.map((s: { watts: number }) => s.watts)).toEqual([1500, 1500, 2000])
    const byKind = Object.fromEntries(batch.brewDay.map((s: { kind: string; measures: string[] }) => [s.kind, s.measures]))
    expect(byKind.mash_in).toEqual(['mash_temp'])                                              // программа ещё не шла — замер рукой
    expect(Object.fromEntries(batch.brewDay.filter((s: { watts: number | null }) => s.watts).map((s: { kind: string; watts: number }) => [s.kind, s.watts])))
      .toEqual({ heat: 1500, rest: 2000, boil: 2400 })
    expect(batch.brewDay.some((s: object) => 'own' in s)).toBe(false)
    expect((await ok(brewer, 'GET', '/equipment'))[0].watts).toEqual({ mash: [1500, 1500, 2000], boil: 2400, heat: null })

    const wrong = await brewer.post('/brews', { recipeId: rid, watts: [1500, 2400] })
    expect(wrong.status).toBe(400)
    expect(wrong.body.detail).toContain('по одной на каждую паузу')
    const plain = await ok(brewer, 'POST', '/brews', { recipeId: rid })                          // без мощности — при загрузке потолок
    expect(plain.brewDay.every((s: { watts: number | null }) => s.watts === null)).toBe(true)
    expect((await ok(brewer, 'GET', '/equipment'))[0].watts.boil).toBe(2400)                    // подставляется последняя заданная
    const heated = await ok(brewer, 'POST', '/brews', { recipeId: rid, watts: [1500, 1500, 2000, 2400], heatWatts: 2500 })
    expect(heated.brewDay.find((s: { kind: string }) => s.kind === 'heat').watts).toBe(2500)
    expect((await ok(brewer, 'GET', '/equipment'))[0].watts.heat).toBe(2500)
    expect((await brewer.post('/brews', { recipeId: rid, watts: [0] })).status).toBe(422)

    const long = (await ok(brewer, 'POST', '/recipes', { ...shortRecipe, mash: Array.from({ length: 8 }, (_, i) => ({ temp: 30 + i, minutes: 2 })) })).id
    const full = await brewer.post('/brews', { recipeId: long, watts: Array(9).fill(1500), heatWatts: 2500 })
    expect(full.status).toBe(400)
    expect(full.body.detail).toContain('нет места')                                           // 8 пауз + кипячение — для нагрева места нет
    expect((await brewer.post('/brews', { recipeId: long, watts: Array(9).fill(1500), heatWatts: 1500 })).status).toBe(200)

    // ограничения — сохранённые у пивоварни пользователя (их сообщает агент), а не по умолчанию
    const me = (await ok(brewer, 'GET', '/auth/me')).id
    const [device] = await db().insert(devices).values({ userId: me, tuyaId: 'tuya-1', name: 'Easy Brew', limits: { ...DEFAULT_LIMITS, maxSteps: 4 } }).returning()
    await db().update(equipment).set({ deviceId: device!.id }).where(eq(equipment.id, eb.id))
    const small = await brewer.post('/brews', { recipeId: rid, watts: [1500, 1500, 2000, 2400], heatWatts: 2500 })
    expect(small.body.detail).toContain('пивоварня помнит 4')

    const pot = await ok(brewer, 'POST', '/equipment', { name: 'Кастрюля', kind: 'manual', volume: 20, efficiency: 75 })
    const onPot = await brewer.post('/brews', { recipeId: rid, equipmentId: pot.id, watts: [1500, 1500, 2000, 2400] })
    expect(onPot.status).toBe(400)
    expect(onPot.body.detail).toContain('только для пивоварни')
  })

  it('день варки: сегодня — идёт, пока не заданы дрожжи или не закончили; задним числом — уже сварено', async () => {
    const { reader, published } = await setup()
    const today = await ok(reader, 'POST', '/brews', { recipeId: published })
    expect(today).toMatchObject({ status: 'running', phase: 'brewday', endedAt: null })
    const past = await ok(reader, 'POST', '/brews', { recipeId: published, startedAt: now() - 3 * DAY })
    expect(past).toMatchObject({ status: 'finished', phase: 'fermenting' })
    await ok(reader, 'POST', `/brews/${today.id}/entries`, { kind: 'pitch' })
    expect((await ok(reader, 'GET', `/brews/${today.id}`)).phase).toBe('fermenting')
    const other = await ok(reader, 'POST', '/brews', { recipeId: published })
    const done = await ok(reader, 'POST', `/brews/${other.id}/finish`)
    expect(done).toMatchObject({ status: 'finished', phase: 'fermenting' })
    expect(done.endedAt).toBeCloseTo(now(), -1)
    expect((await ok(reader, 'POST', `/brews/${other.id}/finish`)).endedAt).toBe(done.endedAt)  // второй раз — ничего
    const third = await ok(reader, 'POST', '/brews', { recipeId: published })
    await ok(reader, 'DELETE', `/brews/${third.id}`)
    expect((await reader.get(`/brews/${third.id}`)).status).toBe(404)
    expect((await reader.delete(`/brews/${third.id}`)).status).toBe(404)
  })

  it('записи складываются в итог: замеры — последние, по времени; правка и удаление', async () => {
    const { author, reader, published } = await setup()
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: published })).id
    const add = (body: object) => reader.post(`/brews/${bid}/entries`, body)

    expect((await add({ kind: 'og' })).status).toBe(400)                                       // замер — со значением
    expect((await add({ kind: 'og', value: 12 })).body).toEqual({ detail: 'значение замера вне разумных пределов — проверьте единицы' })
    expect((await add({ kind: 'note', text: '  ' })).status).toBe(400)                         // заметка — с текстом
    expect((await add({ kind: 'brix', value: 1 })).status).toBe(422)                           // такого вида нет
    expect((await author.post(`/brews/${bid}/entries`, { kind: 'note', text: 'чужая' })).status).toBe(404)

    const t = now()
    await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'og', value: 1.052, at: t - 3 * DAY })
    await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'pitch', text: 'US-05, регидратация', at: t - 3 * DAY })
    await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'fermenter_volume', value: 23.5, at: t - 3 * DAY })
    const fg = await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'fg', value: 1.014 })
    await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'note', text: 'Чистое, сухое' })

    const detail = await ok(reader, 'GET', `/brews/${bid}`)
    expect(detail.entries.map((e: { kind: string }) => e.kind)).toEqual(['og', 'pitch', 'fermenter_volume', 'fg', 'note'])
    expect(detail).toMatchObject({ og: 1.052, fg: 1.014, volume: 23.5 })
    expect(detail.abv).toBeCloseTo(5.1, 1)
    expect(detail.fermentStart).toBeCloseTo(t - 3 * DAY, 2)                                    // от задачи дрожжей
    const [summary] = await ok(reader, 'GET', '/brews')
    expect(summary.entries).toBe(5)
    expect(summary.abv).toBe(detail.abv)
    expect(summary.fermentStart).toBe(detail.fermentStart)

    const edited = await ok(reader, 'PATCH', `/brews/${bid}/entries/${fg.id}`, { value: 1.010, text: 'через неделю' })
    expect(edited).toMatchObject({ kind: 'fg', value: 1.010, at: fg.at, text: 'через неделю' })   // время — прежнее
    expect((await reader.patch(`/brews/${bid}/entries/${fg.id}`, { value: 2 })).status).toBe(400)
    expect((await author.patch(`/brews/${bid}/entries/${fg.id}`, { value: 1.01 })).status).toBe(404)
    expect((await reader.patch(`/brews/${bid}/entries/мусор`, { value: 1.01 })).body).toEqual({ detail: 'запись не найдена' })
    await ok(reader, 'DELETE', `/brews/${bid}/entries/${fg.id}`)
    expect((await ok(reader, 'GET', `/brews/${bid}`)).fg).toBeNull()
    expect((await reader.delete(`/brews/${bid}/entries/${fg.id}`)).status).toBe(404)
  })

  it('«сварили N раз» — разлитые и не вылитые партии; от пивовара — не больше одной в день', async () => {
    const { author, reader, published: rid } = await setup()
    async function brewed(who: Client, extra: object = {}) {
      const bid = (await ok(who, 'POST', '/brews', { recipeId: rid, ...extra })).id
      await ok(who, 'POST', `/brews/${bid}/entries`, { kind: 'package' })
      return bid as string
    }
    await ok(reader, 'POST', '/brews', { recipeId: rid })                                       // не разлита — не в счёт
    expect(await total(reader, rid)).toBe(0)
    await brewed(reader)
    await brewed(reader)                                                                       // второй раз за день — не в счёт
    expect(await total(reader, rid)).toBe(1)
    await brewed(reader, { startedAt: now() - 3 * DAY })
    const spoiled = await brewed(author)                                                       // свой рецепт автор тоже варит
    expect(await total(author, rid)).toBe(3)
    await ok(author, 'POST', `/brews/${spoiled}/entries`, { kind: 'dumped', text: 'заражение' })
    expect(await total(author, rid)).toBe(2)                                                   // вылитая — не в счёт
    const future = await reader.post('/brews', { recipeId: rid, startedAt: now() + 3 * DAY })
    expect(future.status).toBe(400)
    expect(future.body.detail).toBe('дата — не раньше 2000 года и не в будущем')
  })

  it('«вылито» — фаза dumped; удалили запись, закончившую варочный день, — день снова идёт; у задним числом — нет', async () => {
    const { reader, published } = await setup()
    const get = async (bid: string) => ok(reader, 'GET', `/brews/${bid}`)
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: published })).id
    const pitch = await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'pitch' })
    expect((await get(bid)).phase).toBe('fermenting')
    await ok(reader, 'DELETE', `/brews/${bid}/entries/${pitch.id}`)
    expect(await get(bid)).toMatchObject({ phase: 'brewday', status: 'running', endedAt: null })

    const dumped = await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'dumped', text: 'пригорело' })
    const brew = await get(bid)
    expect(brew.phase).toBe('dumped')
    expect(brew.dumpedAt).toBeCloseTo(dumped.at, 3)
    expect(brew.fermentStart).toBeNull()                                                       // вылили в день варки — брожения нет
    expect(ids(await ok(reader, 'GET', '/brews?phase=dumped'))).toEqual([bid])
    expect(ids(await ok(reader, 'GET', '/brews?phase=brewday'))).not.toContain(bid)
    await ok(reader, 'DELETE', `/brews/${bid}/entries/${dumped.id}`)
    expect((await get(bid)).phase).toBe('brewday')

    const twice = (await ok(reader, 'POST', '/brews', { recipeId: published })).id               // «Дрожжи заданы» нажали дважды
    const first = await ok(reader, 'POST', `/brews/${twice}/entries`, { kind: 'pitch' })
    await ok(reader, 'POST', `/brews/${twice}/entries`, { kind: 'pitch' })
    await ok(reader, 'DELETE', `/brews/${twice}/entries/${first.id}`)
    expect((await get(twice)).phase).toBe('fermenting')                                         // вторая осталась — день позади

    const moved = (await ok(reader, 'POST', '/brews', { recipeId: published })).id               // время дрожжей поправили, потом удалили
    const p = await ok(reader, 'POST', `/brews/${moved}/entries`, { kind: 'pitch' })
    const shifted = await ok(reader, 'PATCH', `/brews/${moved}/entries/${p.id}`, { at: p.at - 600 })
    expect(shifted.at).toBeCloseTo(p.at - 600, 3)
    expect((await get(moved)).endedAt).toBeCloseTo(p.at - 600, 3)                               // конец дня — вместе с ней
    await ok(reader, 'DELETE', `/brews/${moved}/entries/${p.id}`)
    expect((await get(moved)).phase).toBe('brewday')

    const past = now() - 3 * DAY
    const old = (await ok(reader, 'POST', '/brews', { recipeId: published, startedAt: past })).id
    const op = await ok(reader, 'POST', `/brews/${old}/entries`, { kind: 'pitch', at: past })
    await ok(reader, 'DELETE', `/brews/${old}/entries/${op.id}`)
    expect((await get(old)).phase).toBe('fermenting')
  })

  it('фаза в списке — то же правило, что на странице; limit', async () => {
    const { reader, published } = await setup()
    const make = async (kinds: string[], extra: object = {}) => {
      const bid = (await ok(reader, 'POST', '/brews', { recipeId: published, ...extra })).id
      for (const kind of kinds) await ok(reader, 'POST', `/brews/${bid}/entries`, { kind, ...(kind === 'note' ? { text: 'x' } : {}) })
      return bid as string
    }
    const made = {
      brewday: await make(['note']), fermenting: await make(['pitch']), packaged: await make(['pitch', 'package']),
      dumped: await make(['package', 'dumped']),
    }
    for (const [phase, bid] of Object.entries(made)) {
      expect(ids(await ok(reader, 'GET', `/brews?phase=${phase}`))).toEqual([bid])
      expect((await ok(reader, 'GET', `/brews/${bid}`)).phase).toBe(phase)
    }
    const all = await ok(reader, 'GET', '/brews')
    expect(all.map((b: { phase: string }) => b.phase)).toEqual(['dumped', 'packaged', 'fermenting', 'brewday'])   // новые первыми
    expect(ids(await ok(reader, 'GET', '/brews?phase=brewday&limit=1'))).toEqual([made.brewday])
    expect((await reader.get('/brews?limit=0')).status).toBe(422)
    expect((await reader.get('/brews?limit=201')).status).toBe(422)
    expect((await reader.get('/brews?phase=ferment')).status).toBe(422)
  })

  it('удалить: записанную задним числом с записями — можно; идущую на пивоварне — нельзя', async () => {
    const { reader, published: rid } = await setup()
    const weekAgo = now() - 7 * DAY
    const brew = await ok(reader, 'POST', '/brews', { recipeId: rid, startedAt: weekAgo })
    expect(brew.startedAt).toBeCloseTo(weekAgo, 2)
    await ok(reader, 'POST', `/brews/${brew.id}/entries`, { kind: 'note', text: 'Запомнить' })
    await ok(reader, 'DELETE', `/brews/${brew.id}`)
    expect((await reader.get(`/brews/${brew.id}`)).status).toBe(404)
    expect(await total(reader, rid)).toBe(0)

    const running = (await ok(reader, 'POST', '/brews', { recipeId: rid })).id
    await db().update(brews).set({ source: 'device' }).where(eq(brews.id, running))             // программа пивоварни идёт
    expect((await reader.delete(`/brews/${running}`)).body).toEqual({ detail: 'варка на пивоварне ещё идёт — удалить можно после её конца' })
    expect((await reader.post(`/brews/${running}/finish`)).status).toBe(409)
    const dumped = await reader.post(`/brews/${running}/entries`, { kind: 'dumped' })
    expect(dumped.status).toBe(409)
    expect(dumped.body.detail).toBe('программа пивоварни ещё идёт — отметить можно после её конца')
  })

  it('не числа и время за пределами календаря — отказ, а не падение', async () => {
    const { reader } = await setup()
    const rid = (await ok(reader, 'POST', '/recipes', shortRecipe)).id
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: rid })).id
    const far = await reader.post(`/brews/${bid}/entries`, { kind: 'note', text: 'x', at: 1e15 })
    expect(far.status).toBe(400)
    expect(far.body.detail).toBe('время записи — не раньше 2000 года и не в будущем')
    // NaN и бесконечность в JSON не передать: 1e400 разбирается в Infinity, NaN — не JSON; ни то ни другое — не 500
    for (const raw of ['{"kind":"stage","value":1e400}', '{"kind":"gravity","value":NaN}', '{"kind":"note","text":"x","at":1e400}']) {
      const res = await reader.request('POST', `/brews/${bid}/entries`, raw, { 'content-type': 'application/json' })
      expect(res.status, raw).toBeGreaterThanOrEqual(400)
      expect(res.status, raw).toBeLessThan(500)
    }
  })

  it('переход к этапу и шагу: номер должен быть, текст — название; при правке номер не меняется', async () => {
    const { reader } = await setup()
    const rid = (await ok(reader, 'POST', '/recipes', {
      ...fullRecipe, fermentation: [{ name: 'Основное', temp: 18, days: 7 }, { temp: 4, days: 2 }],
    })).id
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: rid })).id
    const stage = await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'stage', value: 1 })
    expect(stage.text).toBe('Этап 2')
    expect((await reader.post(`/brews/${bid}/entries`, { kind: 'stage', value: 2 })).body).toEqual({ detail: 'такого этапа в плане брожения нет' })
    expect((await reader.post(`/brews/${bid}/entries`, { kind: 'stage' })).body).toEqual({ detail: 'укажите номер этапа брожения' })
    const step = await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'step', value: 3, text: 'Своя подпись' })
    expect(step.text).toBe('Своя подпись')
    const kept = await ok(reader, 'PATCH', `/brews/${bid}/entries/${stage.id}`, { value: 5, text: 'Холод' })
    expect(kept).toMatchObject({ value: 1, text: 'Холод' })
  })

  it('не больше 500 записей в журнале', async () => {
    const { reader, published } = await setup()
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: published })).id
    await db().$client.query(
      'insert into brew_entries (id, brew_id, kind, text) select gen_random_uuid(), $1, \'note\', \'x\' from generate_series(1, 500)', [bid])
    const res = await reader.post(`/brews/${bid}/entries`, { kind: 'note', text: 'ещё' })
    expect(res.status).toBe(409)
    expect(res.body.detail).toBe('в журнале варки уже 500 записей')
  })

  it('температура партии: её показания и показания её пивоварни, пока сусло в котле', async () => {
    const { reader, published } = await setup()
    const me = (await ok(reader, 'GET', '/auth/me')).id
    const [device] = await db().insert(devices).values({ userId: me, tuyaId: 'tuya-2', name: 'Easy Brew' }).returning()
    await ok(reader, 'POST', '/equipment', { name: 'Easy Brew', kind: 'easybrew', volume: 30, efficiency: 75 })
    const [eb] = await db().select().from(equipment).where(eq(equipment.userId, me))
    await db().update(equipment).set({ deviceId: device!.id }).where(eq(equipment.id, eb!.id))
    const brew = await ok(reader, 'POST', '/brews', { recipeId: published })
    const t0 = now() - 3600                                                                    // варка идёт час
    await db().update(brews).set({ startedAt: new Date(t0 * 1000) }).where(eq(brews.id, brew.id))
    const at = (s: number) => new Date(Math.round((t0 + s) * 1000))
    await db().insert(readings).values([
      { deviceId: device!.id, at: at(-60), temp: 15 },                                          // до варки — не её
      { deviceId: device!.id, at: at(10), temp: 20, target: 66 },                               // нагрев рукой — её
      { deviceId: device!.id, brewId: brew.id, at: at(20), temp: 30, target: 66 },              // её
    ])
    const got = await ok(reader, 'GET', `/brews/${brew.id}/readings`)
    expect(got.map((r: number[]) => r[1])).toEqual([20, 30])
    expect(got[0][0]).toBeCloseTo(t0 + 10, 2)
    expect(got[0][2]).toBe(66)
    const pitchStep = brew.brewDay.find((s: { kind: string }) => s.kind === 'pitch').index
    await ok(reader, 'POST', `/brews/${brew.id}/entries`, { kind: 'step', value: pitchStep, at: t0 + 30 })   // сусло в ферментере
    await db().insert(readings).values({ deviceId: device!.id, at: at(40), temp: 70 })                        // уже следующая вода
    expect((await ok(reader, 'GET', `/brews/${brew.id}/readings`)).map((r: number[]) => r[1])).toEqual([20, 30])
  })

  it('загрузка программы партии (шов для шага 6): рецепт партии; день позади — 409', async () => {
    const { reader, published } = await setup()
    const brew = await ok(reader, 'POST', '/brews', { recipeId: published })
    const viewer = { id: (await ok(reader, 'GET', '/auth/me')).id } as Viewer             // правам нужен только id
    const deps = { db: db() }
    const got = await batchForUpload(deps, viewer, brew.id)
    expect(got).toMatchObject({ brewId: brew.id, recipeId: published })
    expect(got.recipe.name).toBe(fullRecipe.name)
    await ok(reader, 'POST', `/brews/${brew.id}/finish`)
    await expect(batchForUpload(deps, viewer, brew.id)).rejects.toThrow('варочный день этой партии позади')
    const bare = (await ok(reader, 'POST', '/brews', { recipeId: published })).id
    await db().update(brews).set({ batchRecipe: null }).where(eq(brews.id, bare))
    await expect(batchForUpload(deps, viewer, bare)).rejects.toThrow('у этой варки нет рецепта партии')
  })

  it('после удаления нескольких вех день не остаётся закрытым без единой вехи', async () => {
    const { reader, published } = await setup()
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: published })).id
    const pitch = await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'pitch' })
    const dumped = await ok(reader, 'POST', `/brews/${bid}/entries`, { kind: 'dumped', at: pitch.at + 60 })
    await ok(reader, 'DELETE', `/brews/${bid}/entries/${pitch.id}`)
    const middle = await ok(reader, 'GET', `/brews/${bid}`)
    expect(middle).toMatchObject({ phase: 'dumped', endedAt: expect.closeTo(dumped.at, 3) })   // конец дня — на оставшейся вехе
    await ok(reader, 'DELETE', `/brews/${bid}/entries/${dumped.id}`)
    expect(await ok(reader, 'GET', `/brews/${bid}`)).toMatchObject({ phase: 'brewday', status: 'running', endedAt: null })
  })

  it('переход к шагу у партии без рецепта партии — 400, как у Python (шагов нет)', async () => {
    const { reader, published } = await setup()
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: published })).id
    await db().update(brews).set({ batchRecipe: null }).where(eq(brews.id, bid))
    expect((await ok(reader, 'GET', `/brews/${bid}`)).brewDay).toEqual([])
    const res = await reader.post(`/brews/${bid}/entries`, { kind: 'step', value: 0 })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ detail: 'такого шага в варочном дне нет' })
  })

  it('вложенные ответы — с ключами null, как у Python: план, события, программа пивоварни; limit — десятичное целое', async () => {
    const { reader } = await setup()
    const rid = (await ok(reader, 'POST', '/recipes', { ...shortRecipe, hops: [{ use: 'dry_hop', name: 'Citra', amount: 50, day: 3 }] })).id
    const bid = (await ok(reader, 'POST', '/brews', { recipeId: rid })).id
    const me = (await ok(reader, 'GET', '/auth/me')).id
    const [device] = await db().insert(devices).values({ userId: me, tuyaId: 'tuya-n', name: 'Easy Brew' }).returning()
    await db().update(brews).set({ program: { steps: [{ temp: 66, minutes: 60, watts: 2500, additions: [], boil: false }] } })
      .where(eq(brews.id, bid))
    await db().$client.query('insert into events (device_id, brew_id, at, kind, text) values ($1, $2, now(), \'online\', \'на связи\')', [device!.id, bid])
    const raw = (await reader.get(`/brews/${bid}`)).raw.toString()
    const body = JSON.parse(raw)
    expect(body.plan).toEqual({ og: null, fg: null, abv: null, volume: null, efficiency: null, fermentation: null,
      dryHops: [{ day: 3, gravity: null, items: ['Citra 50 г'] }] })
    expect(body.recipe).toEqual({ name: null, id: null, brewId: null, steps: [{ temp: 66, minutes: 60, watts: 2500, additions: [], boil: false, name: null }] })
    expect(body.events).toEqual([{ kind: 'online', text: 'на связи', at: expect.any(Number), alert: null, step: null, addition: null }])
    expect((await reader.get('/brews?limit=0x10')).status).toBe(422)
    expect((await reader.get('/brews?limit=16')).status).toBe(200)
  })

  it('список с фильтром фазы — из одного снимка: партия, разлитая во время запроса, не приходит как «варочный день»', async () => {
    const { reader, published } = await setup()
    for (let i = 0; i < 15; i++) {
      const bid = (await ok(reader, 'POST', '/brews', { recipeId: published })).id
      const [list] = await Promise.all([
        ok(reader, 'GET', '/brews?phase=brewday&limit=1'),
        reader.post(`/brews/${bid}/entries`, { kind: 'package' }),
      ])
      for (const b of list) expect(b.phase).toBe('brewday')
    }
  })
})
