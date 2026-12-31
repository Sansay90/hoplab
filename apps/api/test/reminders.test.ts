// Брожение по плану варки: план и начало брожения в партии, напоминания — вовремя, без повторов, старое молча,
// после розлива и «вылито» — тишина, push — по настройке, в ленте — kind brew, вкладкам — notice; одновременные
// проходы и перезапуск не дают дублей (service/tests/test_reminders.py; правила и тексты — packages/core,
// test/reminders.test.ts и общие примеры shared/reminder-cases.json).
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { remindFerment } from '../src/brews'
import { createDb } from '../src/db'
import { brewReminders, brews, notifications } from '../src/db/schema'
import type { BusMessage } from '../src/events'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { createPushOutbox, makeApp } from './helpers'
import type { Client } from './helpers'
import { people, shortRecipe } from './recipe'

const DAY = 86400
const now = () => Date.now() / 1000
const at = (seconds: number) => new Date(Math.round(seconds * 1000))

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
async function ok(c: Client, method: Method, url: string, body?: unknown) {
  const res = await c.request(method, url, body)
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(200)
  return res.body
}

const fermentRecipe = {
  ...shortRecipe,
  fermentables: [{ name: 'Пилснер', amount: 5, ebc: 3.5 }],
  yeasts: [{ name: 'US-05', attenuation: 80 }],
  hops: [...shortRecipe.hops, { name: 'Citra', amount: 100, use: 'dry_hop', day: 4 }, { name: 'Simcoe', amount: 50, use: 'dry_hop', day: 4 }],
  fermentation: [{ name: 'Основное', temp: 18, days: 7 }, { name: 'Дображивание', temp: 20, days: 3 }],
}
/** Три выдержки, без сухого охмеления. */
const threeStages = {
  ...fermentRecipe,
  hops: shortRecipe.hops,
  fermentation: [...fermentRecipe.fermentation, { name: 'Холодное осветление', temp: 4, days: 3 }],
}
/** Лагер по плотности: 12 °C до 1,024, 14 °C до 1,018, пауза до FG, холодное — выдержка 2 дня; сухое — при 1,020. */
const lager = {
  ...fermentRecipe,
  batch: { volume: 20, efficiency: 75 },
  hops: [...shortRecipe.hops, { name: 'Citra', amount: 50, use: 'dry_hop', day: 5, gravity: 1.020 }],
  fermentation: [
    { name: 'Основное', temp: 12, days: 5, until: 'gravity', gravity: 1.024 },
    { name: 'Подъём', temp: 14, days: 3, until: 'gravity', gravity: 1.018 },
    { name: 'Диацетиловая пауза', temp: 16.5, days: 4, until: 'fg' },
    { name: 'Холодное осветление', temp: 4, days: 2 },
  ],
}

describeDb('напоминания о брожении', () => {
  const db = useTestDb()

  async function setup() {
    const p = await people(db())
    const brewer = p.second
    const me = (await ok(brewer, 'GET', '/auth/me')).id as string
    const tick = (seconds = now()) => remindFerment(p.app.deps, at(seconds))
    return { ...p, brewer, me, tick }
  }

  /** Варка в день t0 с задачей дрожжей тогда же; t0 — в прошлом: записи в будущее не принимаются. */
  async function pitched(brewer: Client, recipe: object, t0: number) {
    const rid = (await ok(brewer, 'POST', '/recipes', recipe)).id
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid, startedAt: t0 })).id as string
    await ok(brewer, 'POST', `/brews/${bid}/entries`, { kind: 'pitch', at: t0 })
    return bid
  }
  const entry = (brewer: Client, bid: string, body: object) => ok(brewer, 'POST', `/brews/${bid}/entries`, body)
  const measure = (brewer: Client, bid: string, t: number, value: number, kind = 'gravity') => entry(brewer, bid, { kind, value, at: t })
  const titles = async (c: Client) => ((await ok(c, 'GET', '/notifications')) as { title: string }[]).map(n => n.title)

  /** Лагер с задачей дрожжей в t0 и замером OG (план + shift); вернуть id и OG по плану. */
  async function lagerBrew(brewer: Client, t0: number, shift = 0) {
    const bid = await pitched(brewer, lager, t0)
    const planOg = (await ok(brewer, 'GET', `/brews/${bid}`)).plan.og as number
    await measure(brewer, bid, t0, Math.round((planOg + shift) * 10000) / 10000, 'og')
    return { bid, planOg }
  }

  // test_plan_start_and_package
  it('план брожения и сухое — в партии; начало брожения — дрожжи, иначе конец варочного дня; розлив', async () => {
    const { brewer } = await setup()
    const rid = (await ok(brewer, 'POST', '/recipes', fermentRecipe)).id
    let brew = await ok(brewer, 'POST', '/brews', { recipeId: rid })
    expect(brew.plan.fermentation).toEqual([
      { name: 'Основное', temp: 18, days: 7, until: 'days', gravity: null },               // без условия — по дням
      { name: 'Дображивание', temp: 20, days: 3, until: 'days', gravity: null },
    ])
    expect(brew.plan.dryHops).toEqual([{ day: 4, gravity: null, items: ['Citra 100 г', 'Simcoe 50 г'] }])
    expect(brew).toMatchObject({ fermentStart: null, packagedAt: null })                    // варочный день идёт
    brew = await ok(brewer, 'POST', `/brews/${brew.id}/finish`)
    expect(brew.fermentStart).toBe(brew.endedAt)                                            // без дрожжей — с конца дня
    const pitch = await entry(brewer, brew.id, { kind: 'pitch', at: brew.startedAt + 3600 })
    const pack = await entry(brewer, brew.id, { kind: 'package' })
    const [summary] = await ok(brewer, 'GET', '/brews')
    expect(summary).toMatchObject({ fermentStart: pitch.at, packagedAt: pack.at })
  })

  // test_past_brew_ferments_from_its_day
  it('записанная задним числом — день позади, брожение с того дня', async () => {
    const { brewer } = await setup()
    const rid = (await ok(brewer, 'POST', '/recipes', fermentRecipe)).id
    const past = await ok(brewer, 'POST', '/brews', { recipeId: rid, startedAt: now() - 3 * DAY })
    expect(past.phase).toBe('fermenting')
    expect(past.fermentStart).toBe(past.startedAt)
  })

  // test_reminders_follow_the_plan
  it('по плану: сухое и следующий этап, без повторов; в ленте — kind brew, push — с партией; после розлива — тишина', async () => {
    const { app, brewer, me, tick, pushes } = await setup()
    const rid = (await ok(brewer, 'POST', '/recipes', fermentRecipe)).id
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid })).id as string
    const t0 = now() - 60
    await entry(brewer, bid, { kind: 'pitch', at: t0 })
    const seen: BusMessage[] = []
    const stop = app.deps.events.subscribe(me, { send: m => void seen.push(m), close: () => undefined })

    expect(await tick(t0 + DAY)).toBe(0)
    expect(await tick(t0 + 3 * DAY + 3600)).toBe(1)                                       // сухое на 4-й день
    expect(seen).toEqual([{ type: 'notice', data: {} }])                                    // вкладкам — после commit
    expect(await tick(t0 + 3 * DAY + 7200)).toBe(0)                                       // без повторов
    expect(await tick(t0 + 7 * DAY + 3600)).toBe(1)                                       // следующий этап
    stop()

    const [stage, dry] = await ok(brewer, 'GET', '/notifications')
    expect(stage).toMatchObject({ kind: 'brew', brew: { id: bid, name: fermentRecipe.name }, actor: null })
    expect(stage).toMatchObject({ title: 'Пора: Дображивание', text: '20 °C, 3 дн.' })
    expect(dry).toMatchObject({ title: 'Сухое охмеление', text: 'Citra 100 г, Simcoe 50 г' })
    const name = fermentRecipe.name
    expect(pushes.map(p => p.note.title)).toEqual([`Сухое охмеление — «${name}»`, `Пора: Дображивание — «${name}»`])
    expect(pushes[0]).toEqual({ userId: me, note: { title: `Сухое охмеление — «${name}»`, body: 'Citra 100 г, Simcoe 50 г', tag: `brew-${bid}`, url: `/brews/${bid}` } })
    const rows = await db().select().from(brewReminders).where(eq(brewReminders.brewId, bid))
    expect(rows.map(r => [r.key, r.silent, r.sentAt !== null]).sort()).toEqual([['dry-4', false, true], ['stage-1', false, true]])
    const [data] = await db().select({ data: notifications.data }).from(notifications).where(eq(notifications.brewId, bid)).limit(1)
    expect(Object.keys(data!.data).sort()).toEqual(['text', 'title'])

    await entry(brewer, bid, { kind: 'package' })
    expect(await tick(t0 + 10 * DAY + 3600)).toBe(0)                                      // разлили — конец не напоминаем
  })

  // test_old_plan_is_skipped_and_push_follows_setting
  it('прошедшее больше 12 ч назад — отмечается молча; push — по настройке, на сайте — всегда; чужим — ничего', async () => {
    const { brewer, tick, pushes, client } = await setup()
    const rid = (await ok(brewer, 'POST', '/recipes', fermentRecipe)).id
    const longAgo = now() - 9 * DAY                                                        // записали задним числом
    const bid = (await ok(brewer, 'POST', '/brews', { recipeId: rid, startedAt: longAgo })).id
    expect(await tick()).toBe(0)                                                           // прошедшее — молча
    const silent = await db().select().from(brewReminders).where(eq(brewReminders.brewId, bid))
    expect(silent.map(r => [r.key, r.silent]).sort()).toEqual([['dry-4', true], ['stage-1', true]])
    await ok(brewer, 'PUT', '/notifications/settings', { pushBrews: false })
    expect(await tick(longAgo + 10 * DAY + 600)).toBe(1)                                   // конец брожения по плану
    expect(pushes).toEqual([])
    expect((await ok(brewer, 'GET', '/notifications/unread')).count).toBe(1)
    const other = client()
    await other.signup('other@test.local')
    expect(await ok(other, 'GET', '/notifications')).toEqual([])
  })

  // test_stage_by_fact_shifts_the_rest
  it('этап, начатый по факту, — не напоминаем, следующие — от факта', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, threeStages, t0)
    expect((await brewer.post(`/brews/${bid}/entries`, { kind: 'stage', value: 3 })).status).toBe(400)   // этапы 1 и 2
    expect((await brewer.post(`/brews/${bid}/entries`, { kind: 'stage' })).status).toBe(400)
    const moved = await entry(brewer, bid, { kind: 'stage', value: 1, at: t0 + 5 * DAY })
    expect(moved.text).toBe('Дображивание')                                                // название — из плана
    expect(await tick(t0 + 5 * DAY + 600)).toBe(0)                                        // начатый по факту — молча
    expect(await tick(t0 + 8 * DAY + 600)).toBe(1)                                        // холодное — 3 дня от факта
    expect((await titles(brewer))[0]).toBe('Пора: Холодное осветление')
  })

  // test_cold_crash_starts_the_cold_stage
  it('холодное осветление начинает холодный этап; конец — от факта', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, threeStages, t0)
    expect(await tick(t0 + 7 * DAY + 600)).toBe(1)                                        // дображивание — по плану
    await entry(brewer, bid, { kind: 'cold_crash', at: t0 + 9 * DAY })                    // на день раньше
    expect(await tick(t0 + 10 * DAY + 600)).toBe(0)                                       // холодное уже начато
    expect(await tick(t0 + 12 * DAY + 600)).toBe(1)                                       // конец — 9 + 3
    expect((await titles(brewer))[0]).toBe('Брожение по плану закончено')
  })

  // test_jump_ahead_silences_skipped_stage
  it('холодное начато, не дождавшись дображивания, — «Пора: Дображивание» не зовёт назад', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, threeStages, t0)
    await entry(brewer, bid, { kind: 'cold_crash', at: t0 + 6 * DAY })
    expect(await tick(t0 + 7 * DAY + 600)).toBe(0)
  })

  // test_recorded_dry_hop_is_silent
  it('сухое заложено раньше дня по плану и записано — напоминания нет', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, fermentRecipe, t0)
    await entry(brewer, bid, { kind: 'dry_hop', text: 'Citra 100 г, Simcoe 50 г', at: t0 + 2 * DAY })
    expect(await tick(t0 + 3 * DAY + 600)).toBe(0)
  })

  // test_backdated_measure_still_notifies
  it('замер внесли через 13 ч после того, как сняли, — «закончилось» всё равно приходит', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 6 * DAY - 13 * 3600
    const bid = await pitched(brewer, threeStages, t0)
    for (const [day, sg] of [[2, 1.030], [4, 1.012], [6, 1.0115]] as const) await measure(brewer, bid, t0 + day * DAY, sg)
    expect(await tick()).toBe(1)
    expect((await titles(brewer))[0]).toBe('Похоже, брожение закончилось')
  })

  // test_stable_gravity
  it('плотность стоит двое суток — «похоже, закончилось», один раз', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, threeStages, t0)
    for (const [day, sg] of [[2, 1.030], [4, 1.012], [5, 1.012]] as const) await measure(brewer, bid, t0 + day * DAY, sg)
    expect(await tick(t0 + 5 * DAY + 600)).toBe(0)                                        // сутки — мало
    await measure(brewer, bid, t0 + 6 * DAY, 1.0115)
    expect(await tick(t0 + 6 * DAY + 600)).toBe(1)                                        // двое суток в пределах 0,001
    const [stable] = await ok(brewer, 'GET', '/notifications')
    expect(stable.title).toBe('Похоже, брожение закончилось')
    expect(stable.text).toMatch(/можно переходить к этапу «Дображивание»$/)
    expect(await tick(t0 + 6 * DAY + 1200)).toBe(0)
  })

  // test_stuck_then_dumped
  it('встала выше плана на тёплом этапе — «застряло», к холоду не зовём; вылитая — без напоминаний', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, { ...threeStages, batch: { volume: 20, efficiency: 75 } }, t0)
    const high = Math.round(((await ok(brewer, 'GET', `/brews/${bid}`)).plan.fg + 0.008) * 10000) / 10000
    for (const [day, sg] of [[2, 1.030], [4, high], [6, high]] as const) await measure(brewer, bid, t0 + day * DAY, sg)
    expect(await tick(t0 + 6 * DAY + 600)).toBe(1)
    const [stuck] = await ok(brewer, 'GET', '/notifications')
    expect(stuck.title).toBe('Похоже, брожение застряло')
    expect(stuck.text).toMatch(/Поднимите температуру на 2–3 °C и взболтайте дрожжи$/)
    expect(await tick(t0 + 7 * DAY + 600)).toBe(0)                                        // «Пора: Дображивание» — нет
    await entry(brewer, bid, { kind: 'dumped' })
    expect(await tick(t0 + 10 * DAY + 600)).toBe(0)                                       // вылито — и «Пора: Холодное» нет
  })

  // test_stages_by_gravity
  it('по плотности: дошли до цели — пора; «до FG» — встала; дни — только прикидка', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const { bid } = await lagerBrew(brewer, t0)
    await measure(brewer, bid, t0 + 3 * DAY, 1.032)
    expect(await tick(t0 + 3 * DAY + 600)).toBe(0)
    await measure(brewer, bid, t0 + 6 * DAY, 1.023)                                        // 5 дней прошли — по плотности
    expect(await tick(t0 + 6 * DAY + 600)).toBe(1)
    const [n] = await ok(brewer, 'GET', '/notifications')
    expect(n.title).toBe('Пора: Подъём')
    expect(n.text).toMatch(/^Плотность 1,023/)
    expect(n.text).toContain('14 °C, до 1,018')

    await entry(brewer, bid, { kind: 'stage', value: 1, at: t0 + 6 * DAY })
    await measure(brewer, bid, t0 + 8 * DAY, 1.0175)                                       // и подъём, и сухое
    expect(await tick(t0 + 8 * DAY + 600)).toBe(2)
    expect(await titles(brewer)).toEqual(expect.arrayContaining(['Пора: Диацетиловая пауза', 'Сухое охмеление']))

    await entry(brewer, bid, { kind: 'stage', value: 2, at: t0 + 8 * DAY })
    await measure(brewer, bid, t0 + 9 * DAY, 1.012)
    await measure(brewer, bid, t0 + 10 * DAY, 1.012)
    expect(await tick(t0 + 10 * DAY + 600)).toBe(0)                                       // сутки — мало
    await measure(brewer, bid, t0 + 11 * DAY, 1.0115)
    expect(await tick(t0 + 11 * DAY + 600)).toBe(1)                                       // двое суток — конечная
    const [fg] = await ok(brewer, 'GET', '/notifications')
    expect(fg.title).toBe('Пора: Холодное осветление')
    expect(fg.text).toContain('не меняется двое суток')
    expect(await tick(t0 + 11 * DAY + 1200)).toBe(0)                                      // без «похоже» вдогонку
  })

  // test_target_follows_actual_og
  it('сварили плотнее плана — цель выше: та же доля сбраживания', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const { bid, planOg } = await lagerBrew(brewer, t0, 0.004)
    const target = 1 + ((1.024 - 1) * (planOg + 0.004 - 1)) / (planOg - 1)
    expect(target).toBeGreaterThan(1.025)
    await measure(brewer, bid, t0 + 4 * DAY, Math.round((target - 0.0003) * 10000) / 10000)  // выше цели рецепта, ниже своей
    expect(await tick(t0 + 4 * DAY + 600)).toBe(1)
    expect((await titles(brewer))[0]).toBe('Пора: Подъём')
  })

  // test_slowdown_and_measure_reminders
  it('цель не наступает, а брожение встало — пора; дни прошли без замеров — пора замерить, раз в сутки', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const { bid } = await lagerBrew(brewer, t0)
    expect(await tick(t0 + 5 * DAY + 600)).toBe(1)
    expect((await titles(brewer))[0]).toBe('Пора замерить плотность')
    expect(await tick(t0 + 5 * DAY + 1200)).toBe(0)
    await measure(brewer, bid, t0 + 6 * DAY, 1.0300)
    await measure(brewer, bid, t0 + 7 * DAY, 1.0290)                                       // −0,001 за сутки
    expect(await tick(t0 + 7 * DAY + 600)).toBe(1)
    const [slow] = await ok(brewer, 'GET', '/notifications')
    expect(slow.title).toBe('Пора: Подъём')
    expect(slow.text).toMatch(/^Брожение замедлилось/)
  })

  // test_no_late_stable_after_fg_stage
  it('пауза после «до FG» — «похоже, закончилось» по замерам прошлого этапа вдогонку не приходит', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const { bid } = await lagerBrew(brewer, t0)
    for (const value of [1, 2]) await entry(brewer, bid, { kind: 'stage', value, at: t0 + value * DAY })
    for (const [day, sg] of [[3, 1.012], [4, 1.012], [5, 1.0115]] as const) await measure(brewer, bid, t0 + day * DAY, sg)
    expect(await tick(t0 + 5 * DAY + 600)).toBe(1)                                        // «до FG» — пора к холоду
    await entry(brewer, bid, { kind: 'stage', value: 3, at: t0 + 5 * DAY + 900 })
    expect(await tick(t0 + 5 * DAY + 1200)).toBe(0)
    expect(await titles(brewer)).toEqual(['Пора: Холодное осветление'])
  })

  // test_texts_use_batch_targets
  it('в уведомлении — цель партии (от фактической OG), а не рецепта', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const { bid, planOg } = await lagerBrew(brewer, t0, 0.004)
    await measure(brewer, bid, t0 + 4 * DAY, 1.024)
    expect(await tick(t0 + 4 * DAY + 600)).toBe(1)
    const [n] = await ok(brewer, 'GET', '/notifications')
    const next = 1 + ((1.018 - 1) * (planOg + 0.004 - 1)) / (planOg - 1)
    expect(n.text).toContain(`до ${next.toFixed(3).replace('.', ',')}`)
    expect(n.text).not.toContain('до 1,018')
  })

  // test_slowdown_counts_from_stage_start
  it('второй этап «до плотности»: половина пути — от плотности на его начало, а не от OG', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const { bid } = await lagerBrew(brewer, t0)
    await measure(brewer, bid, t0 + 4 * DAY, 1.0235)
    await entry(brewer, bid, { kind: 'stage', value: 1, at: t0 + 4 * DAY + 600 })
    await tick(t0 + 4 * DAY + 1200)
    await measure(brewer, bid, t0 + 5 * DAY + 900, 1.022)                                  // −0,0015 за сутки, до 1,018 далеко
    expect(await tick(t0 + 5 * DAY + 1200)).toBe(0)
  })

  // test_dry_hop_by_gravity_asks_to_measure
  it('сухое по плотности на плане из выдержек: в его день без замеров — «пора замерить», дошли — «сухое»', async () => {
    const { brewer, tick } = await setup()
    const recipe = { ...threeStages, hops: [...threeStages.hops, { name: 'Citra', amount: 50, use: 'dry_hop', day: 3, gravity: 1.020 }] }
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, recipe, t0)
    expect(await tick(t0 + 2 * DAY + 600)).toBe(1)
    const [n] = await ok(brewer, 'GET', '/notifications')
    expect(n.title).toBe('Пора замерить плотность')
    expect(n.text).toContain('Сухое охмеление (Citra 50 г)')
    await measure(brewer, bid, t0 + 3 * DAY, 1.019)
    expect(await tick(t0 + 3 * DAY + 600)).toBe(1)
    expect((await titles(brewer))[0]).toBe('Сухое охмеление')
  })

  // test_fermentation_stage_is_checked
  it('«до плотности» без плотности и плотность вне разумного — 422; дни у этапа по плотности необязательны', async () => {
    const { brewer } = await setup()
    const stage = { name: 'Основное', temp: 12, until: 'gravity' }
    expect((await brewer.post('/recipes', { ...fermentRecipe, fermentation: [stage] })).status).toBe(422)
    expect((await brewer.post('/recipes', { ...fermentRecipe, fermentation: [{ ...stage, gravity: 1.5 }] })).status).toBe(422)
    const rid = (await ok(brewer, 'POST', '/recipes', { ...fermentRecipe, fermentation: [{ ...stage, gravity: 1.024 }] })).id
    expect((await ok(brewer, 'GET', `/recipes/${rid}`)).fermentation[0].days).toBe(0)
  })

  it('одновременные проходы — одно уведомление и одна отметка на ключ', async () => {
    const { app, brewer, tick, pushes } = await setup()
    const t0 = now() - 14 * DAY
    const bid = await pitched(brewer, threeStages, t0)
    const counts = await Promise.all([1, 2, 3, 4].map(() => tick(t0 + 7 * DAY + 600)))
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1)
    expect(await titles(brewer)).toEqual(['Пора: Дображивание'])
    expect(pushes).toHaveLength(1)
    expect(await db().select().from(brewReminders).where(eq(brewReminders.brewId, bid))).toHaveLength(1)
    // и через планировщик: задачи одной очереди не накладываются, повтор ничего не шлёт
    await Promise.all([1, 2].map(() => app.deps.jobs.run('reminders', { now: at(t0 + 7 * DAY + 900) })))
    expect(await titles(brewer)).toHaveLength(1)
  })

  it('перезапуск: новый планировщик на той же базе не шлёт уже отправленного', async () => {
    const { app, brewer, pushes } = await setup()
    const t0 = now() - 14 * DAY
    await pitched(brewer, threeStages, t0)
    await app.deps.jobs.run('reminders', { now: at(t0 + 7 * DAY + 600) })
    expect(await titles(brewer)).toHaveLength(1)
    await app.deps.jobs.close()                                                            // прежний процесс остановлен
    // новый процесс: своё приложение, свой пул, планировщик, шина и push — память пуста, состояние только в базе
    const push = createPushOutbox()
    const restarted = await makeApp({}, createDb(testDatabaseUrl() ?? ''), { pusher: push.pusher })
    try {
      await restarted.deps.jobs.run('reminders', { now: at(t0 + 7 * DAY + 900) })
      expect(await titles(brewer)).toHaveLength(1)
      expect([...pushes, ...push.sent]).toHaveLength(1)
    } finally {
      await restarted.close()
    }
  })

  it('план, который не читается, не мешает напоминаниям других партий', async () => {
    const { brewer, tick } = await setup()
    const t0 = now() - 14 * DAY
    const broken = await pitched(brewer, threeStages, t0)
    await pitched(brewer, threeStages, t0)
    await db().update(brews).set({ plan: { fermentation: [{ temp: 'тепло' }] } }).where(eq(brews.id, broken))
    expect(await tick(t0 + 7 * DAY + 600)).toBe(1)
  })
})
