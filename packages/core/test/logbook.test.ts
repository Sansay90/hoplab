// Журнал партии: проверка записей и времени, итог и фаза, конец и возврат варочного дня, план варки и рецепт партии
// (service/app/brewery/logbook.py, brewday.py: end_day, reopen_day; тесты — service/tests/test_logbook.py).
import { describe, expect, it } from 'vitest'
import type { DayState, Recipe } from '../src'
import {
  afterEntryAdded, afterEntryMoved, afterEntryRemoved, batchRecipe, brewPhase, BrewError, checkAt, checkEntry, endDay,
  endedBy, ENTRY_KINDS, fermentStart, hasFermentation, planOf, recipeSchema, reopenDay, stageName, stepName, summaryOf,
} from '../src'

const NOW = 1_800_000_000
const DAY = 86400

describe('запись журнала', () => {
  it('замер — со значением в своих пределах, заметка — с текстом', () => {
    expect(checkEntry('og', 1.052, '  ')).toEqual({ value: 1.052, text: null })
    expect(checkEntry('pitch', 5, ' US-05 ')).toEqual({ value: null, text: 'US-05' })      // у вехи значения нет
    expect(() => checkEntry('og', null, null)).toThrow('укажите значение замера')
    expect(() => checkEntry('og', 12, null)).toThrow('вне разумных пределов')               // 12 — это °P, а нужен SG
    expect(() => checkEntry('gravity', Number.NaN, null)).toThrow(BrewError)
    expect(() => checkEntry('note', null, '  ')).toThrow('напишите текст заметки')
    expect(() => checkEntry('brix', 1, null)).toThrow('неизвестный вид записи')
    expect(() => checkEntry('note', null, 'я'.repeat(2001))).toThrow('текст длиннее 2000 знаков')
    expect(checkEntry('note', null, '🍺'.repeat(2000)).text).toHaveLength(4000)               // знаки, а не UTF-16
    expect(checkEntry('temp', -5, null).value).toBe(-5)
    expect(checkEntry('fermenter_volume', 2000, null).value).toBe(2000)
  })

  it('переход: этап — целый номер от 1, шаг — от 0', () => {
    expect(checkEntry('stage', 1, null).value).toBe(1)
    expect(checkEntry('step', 0, null).value).toBe(0)
    expect(() => checkEntry('stage', 0, null)).toThrow('укажите номер этапа брожения')
    expect(() => checkEntry('stage', Number.POSITIVE_INFINITY, null)).toThrow('укажите номер этапа брожения')
    expect(() => checkEntry('step', 1.5, null)).toThrow('укажите номер шага варочного дня')
    expect(() => checkEntry('step', null, null)).toThrow('укажите номер шага варочного дня')
  })

  it('время — не раньше 2000 года и не в будущем (сутки запаса на часовые пояса)', () => {
    expect(checkAt(null, NOW)).toBe(NOW)
    expect(checkAt(NOW - 3 * DAY, NOW)).toBe(NOW - 3 * DAY)
    expect(checkAt(NOW + DAY - 1, NOW)).toBe(NOW + DAY - 1)
    for (const bad of [NOW + 3 * DAY, 1e15, 946684799, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => checkAt(bad, NOW, 'время записи')).toThrow('время записи — не раньше 2000 года и не в будущем')
    }
  })

  it('виды записей — те же, что разрешает база', () => {
    expect(ENTRY_KINDS).toHaveLength(21)
    expect(ENTRY_KINDS.slice(-3)).toEqual(['note', 'stage', 'step'])
  })
})

describe('итог и фаза', () => {
  const rows = [
    { kind: 'og', value: 1.050, at: 1 }, { kind: 'og', value: 1.052, at: 2 }, { kind: 'pitch', value: null, at: 3 },
    { kind: 'pitch', value: null, at: 4 }, { kind: 'fermenter_volume', value: 23.5, at: 5 }, { kind: 'note', value: null, at: 6 },
  ]

  it('замеры — последние, вехи — первые', () => {
    expect(summaryOf(rows)).toEqual({ og: 1.052, pitch: 3, fermenter_volume: 23.5 })
    expect(summaryOf([])).toEqual({})
  })

  it('вылито важнее «разлито», дальше — идёт ли варочный день', () => {
    expect(brewPhase(null, {})).toBe('brewday')
    expect(brewPhase(10, {})).toBe('fermenting')
    expect(brewPhase(10, { package: 20 })).toBe('packaged')
    expect(brewPhase(null, { package: 20, dumped: 30 })).toBe('dumped')
  })

  it('начало брожения: дрожжи, иначе конец дня — если брожение в плане и день закончило не «вылито»', () => {
    const plan = { fermentation: [{ name: null, temp: 18, days: 7, until: 'days' as const, gravity: null }] }
    expect(fermentStart({ startedAt: 0, dayEndedAt: 50 }, { pitch: 40 }, null)).toBe(40)
    expect(fermentStart({ startedAt: 0, dayEndedAt: 50 }, {}, plan)).toBe(50)
    expect(fermentStart({ startedAt: 0, dayEndedAt: 50 }, {}, null)).toBeNull()                    // проверка на воде
    expect(fermentStart({ startedAt: 0, dayEndedAt: null }, {}, plan)).toBeNull()                  // день ещё идёт
    expect(fermentStart({ startedAt: 0, dayEndedAt: 50 }, { dumped: 50 }, plan)).toBeNull()        // вылили в день варки
    expect(fermentStart({ startedAt: 50, dayEndedAt: 50 }, { dumped: 50 }, plan)).toBe(50)         // задним числом
    expect(hasFermentation({ dryHops: [{ day: 3, gravity: null, items: ['Citra'] }] })).toBe(true)
    expect(hasFermentation({ fermentation: [], dryHops: [] })).toBe(false)
  })
})

describe('варочный день: конец и возврат', () => {
  const manual: DayState = { source: 'manual', status: 'running', startedAt: 100, dayEndedAt: null, endedAt: null }
  const device: DayState = { ...manual, source: 'device' }

  it('конец дня у партии без пивоварни — и конец статуса; у пивоварни статус ведёт программа', () => {
    expect(endDay(manual, 200)).toEqual({ dayEndedAt: 200, status: 'finished', endedAt: 200 })
    expect(endDay(device, 200)).toEqual({ dayEndedAt: 200 })
    expect(endDay({ ...manual, dayEndedAt: 150, status: 'finished' }, 200)).toEqual({})
  })

  it('возврат дня: статус — только если кончился вместе с днём', () => {
    expect(reopenDay({ ...manual, status: 'finished', dayEndedAt: 200, endedAt: 200 }, 200)).toEqual({ dayEndedAt: null, status: 'running', endedAt: null })
    expect(reopenDay({ ...manual, status: 'finished', dayEndedAt: 200, endedAt: 190 }, 200)).toEqual({ dayEndedAt: null })
  })

  it('вехи дня: дрожжи и «вылито» заканчивают, правка времени двигает конец, удаление возвращает', () => {
    expect(afterEntryAdded(manual, 'pitch', 200)).toEqual({ dayEndedAt: 200, status: 'finished', endedAt: 200 })
    expect(afterEntryAdded(manual, 'note', 200)).toBeNull()
    const ended = { ...manual, status: 'finished', dayEndedAt: 200, endedAt: 200 }
    expect(afterEntryAdded(ended, 'dumped', 300)).toBeNull()                                    // день уже позади
    expect(afterEntryMoved(ended, 'pitch', 200, 150)).toEqual({ dayEndedAt: 150, endedAt: 150 })
    expect(afterEntryMoved({ ...ended, endedAt: 190 }, 'pitch', 200, 150)).toEqual({ dayEndedAt: 150 })
    expect(afterEntryMoved(ended, 'pitch', 210, 150)).toBeNull()                                // день закончила не она
    expect(afterEntryMoved(ended, 'og', 200, 150)).toBeNull()
    expect(afterEntryRemoved(ended, 'pitch', 200, [])).toEqual({ dayEndedAt: null, status: 'running', endedAt: null })
    expect(afterEntryRemoved(ended, 'pitch', 200, [200])).toEqual({ dayEndedAt: 200, endedAt: 200 })   // вторая — в то же время
    // осталась другая веха — конец дня переезжает на неё: удалят и её — день откроется
    expect(afterEntryRemoved(ended, 'pitch', 200, [260, 230])).toEqual({ dayEndedAt: 230, endedAt: 230 })
    expect(afterEntryRemoved({ ...ended, endedAt: 190 }, 'pitch', 200, [230])).toEqual({ dayEndedAt: 230 })
    expect(afterEntryRemoved(ended, 'dumped', 260, [200])).toBeNull()                           // день закончила не она
    const past = { ...manual, status: 'finished', startedAt: 200, dayEndedAt: 200, endedAt: 200 }
    expect(endedBy(past, 200)).toBe(false)
    expect(afterEntryRemoved(past, 'pitch', 200, [])).toBeNull()                                 // задним числом — день не вернуть
  })
})

/** Рецепт партии старого сервиса и план по нему — из дампа старой базы (apps/api/test/fixtures/legacy.sql). */
const PILSNER = {
  boil: { minutes: 90 },
  hops: [{ use: 'boil', name: 'Saaz', alpha: 3.5, amount: 40.0, minutes: 60 }, { use: 'boil', name: 'Saaz', alpha: 3.5, amount: 26.7, minutes: 15 },
    { day: 5, use: 'dry_hop', name: 'Saaz', alpha: 3.5, amount: 20.0 }],
  mash: [{ name: 'Белковая', temp: 52.0, minutes: 10 }, { name: 'Осахаривание', temp: 65.0, minutes: 50 }, { name: 'Мэш-аут', temp: 78.0, minutes: 10 }],
  name: 'Чешский пилснер',
  batch: { volume: 20.0, efficiency: 72.0, evaporation: 3.0 },
  yeasts: [{ form: 'dry', name: 'W-34/70', unit: 'pkg', amount: 2, attenuation: 80.0 }],
  targets: { fg: 1.0095022803983802, og: 1.0475114019919007, abv: 5.053810435529233, ebc: 10.599781271220357, ibu: 21.980601119837132 },
  fermentables: [{ ebc: 3.5, use: 'mash', kind: 'grain', name: 'Pilsner', amount: 4.073 }, { ebc: 90.0, use: 'mash', kind: 'grain', name: 'Caramunich I', amount: 0.231 }],
  fermentation: [{ days: 10.0, name: 'Основное', temp: 10.0, until: 'gravity', gravity: 1.02 }, { days: 3.0, name: 'Диацетиловая пауза', temp: 16.0, until: 'days' },
    { days: 21.0, name: 'Лагеризация', temp: 3.0, until: 'days' }],
}
const PILSNER_PLAN = {
  fg: 1.0095022803983802, og: 1.0475114019919007, abv: 5.053810435529233, volume: 20.0, efficiency: 72.0,
  dryHops: [{ day: 5, items: ['Saaz 20 г'], gravity: null }],
  fermentation: [{ days: 10.0, name: 'Основное', temp: 10.0, until: 'gravity', gravity: 1.02 }, { days: 3.0, name: 'Диацетиловая пауза', temp: 16.0, until: 'days', gravity: null },
    { days: 21.0, name: 'Лагеризация', temp: 3.0, until: 'days', gravity: null }],
}

describe('план варки', () => {
  it('как у старого сервиса — по рецепту партии из его базы', () => {
    expect(planOf(recipeSchema.parse(PILSNER))).toEqual(PILSNER_PLAN)
  })

  it('этап без дней «по дням» — не этап; ни показателей, ни брожения — плана нет', () => {
    expect(planOf({ fermentation: [{ temp: 18, days: 0 }] })).toBeNull()
    expect(planOf({ batch: { volume: 20 } })).toBeNull()                                          // объём — ещё не план
    expect(planOf({ fermentation: [{ temp: 18, until: 'fg' }] })).toEqual({
      fermentation: [{ name: null, temp: 18, days: 0, until: 'fg', gravity: null }],
    })
    expect(planOf({ targets: { og: 1.050, fg: 1.010 } })).toEqual({ og: 1.050, fg: 1.010, abv: expect.closeTo(5.34, 2) })
  })

  it('названия этапа и шага по номеру', () => {
    expect(stageName(PILSNER_PLAN as never, 1)).toBe('Диацетиловая пауза')
    expect(stageName({ fermentation: [PILSNER_PLAN.fermentation[0]!, { ...PILSNER_PLAN.fermentation[1]!, name: null }] } as never, 1)).toBe('Этап 2')
    expect(() => stageName(PILSNER_PLAN as never, 0)).toThrow('такого этапа в плане брожения нет')   // первый — с дрожжами
    expect(() => stageName(null, 1)).toThrow(BrewError)
    expect(stepName([{ name: 'Подготовка' }], 0)).toBe('Подготовка')
    expect(() => stepName([{ name: 'Подготовка' }], 1)).toThrow('такого шага в варочном дне нет')
    expect(() => stepName([{ name: 'Подготовка' }], -1)).toThrow(BrewError)
  })
})

describe('рецепт партии', () => {
  const recipe: Recipe = recipeSchema.parse({
    name: 'Пиво', batch: { volume: 25, efficiency: 75 },
    fermentables: [{ name: 'Пилснер', amount: 5, ebc: 3.5 }], yeasts: [{ name: 'US-05', attenuation: 80 }],
    mash: [{ temp: 66, minutes: 60, watts: 2000 }, { temp: 78, minutes: 10 }], boil: { minutes: 60, watts: 2500 }, heat: { watts: 2500 },
  })
  const pot = { kind: 'manual', volume: 12.5, efficiency: 60, evaporation: 3 }
  const easybrew = { kind: 'easybrew', volume: 30, efficiency: 75, evaporation: 3.5 }

  it('без оборудования — как есть, без мощности', () => {
    const r = batchRecipe(recipe, null)
    expect(r.batch).toEqual({ volume: 25, efficiency: 75, evaporation: null })
    expect(r.fermentables[0]!.amount).toBe(5)
    expect(r.heat).toBeNull()
    expect(r.mash.map(s => s.watts)).toEqual([null, null])
    expect(r.targets.og).toBeGreaterThan(1.04)
  })

  it('под объём и эффективность оборудования, с его испарением', () => {
    const r = batchRecipe(recipe, pot)
    expect(r.batch).toEqual({ volume: 12.5, efficiency: 60, evaporation: 3 })
    expect(r.fermentables[0]!.amount).toBeCloseTo(5 * 0.5 * 75 / 60, 3)
    expect(r.targets.og).toBeCloseTo(batchRecipe(recipe, null).targets.og!, 3)                   // то же пиво
  })

  it('мощность ТЭНа — только у пивоварни, по одной на паузу и на кипячение', () => {
    expect(() => batchRecipe(recipe, pot, [1500, 1500, 2400])).toThrow('мощность ТЭНа задают только для пивоварни')
    expect(() => batchRecipe(recipe, null, null, 2500)).toThrow('только для пивоварни')
    expect(() => batchRecipe(recipe, easybrew, [1500, 2400])).toThrow('по одной на каждую паузу')
    const r = batchRecipe(recipe, easybrew, [1500, 2000, 2400], 2500)
    expect(r.mash.map(s => s.watts)).toEqual([1500, 2000])
    expect(r.boil?.watts).toBe(2400)
    expect(r.heat).toEqual({ watts: 2500 })
    expect(batchRecipe(recipe, easybrew, []).boil?.watts).toBeNull()                            // пустой список — не задана
    const noMash = recipeSchema.parse({ name: 'Экстракт', boil: { minutes: 60 } })
    expect(() => batchRecipe(noMash, easybrew, null, 2500)).toThrow('нагрев — до первой паузы, а пауз нет')
  })

  it('свой нагрев — лишний шаг программы: сверх памяти пивоварни — отказ', () => {
    const long = recipeSchema.parse({ name: 'Длинный', mash: Array.from({ length: 8 }, (_, i) => ({ temp: 30 + i, minutes: 2 })), boil: { minutes: 3 } })
    expect(() => batchRecipe(long, easybrew, Array(9).fill(1500), 2500, 9)).toThrow('нагреву своей мощностью нет места: программа с ним — 10 шагов, пивоварня помнит 9')
    expect(batchRecipe(long, easybrew, Array(9).fill(1500), 1500, 9).heat).toEqual({ watts: 1500 })   // как у паузы — шага нет
    expect(batchRecipe(long, easybrew, Array(9).fill(1500), 2500, null).heat).toEqual({ watts: 2500 })
  })
})
