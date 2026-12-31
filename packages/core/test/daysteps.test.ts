// Шаги варочного дня из рецепта партии, текущий шаг по записям «step» и событиям пивоварни, таймеры шагов и что с ними
// делать (service/app/brewery/brewday.py, ticker.py; тесты — service/tests/test_brewday.py).
import { describe, expect, it } from 'vitest'
import type { DeviceEventFact, Reminder } from '../src'
import { additionLabel, additionSlots, dayTimers, dueReminders, nextReminderAt, progress, stepSchedule, stepsOf } from '../src'

/** Короткая программа (service/tests/data/recipe_short.json): три паузы по 2 мин, кипячение 3 мин, закладки за 2 и 1 мин. */
const SHORT = {
  hops: [{ use: 'boil' as const, name: 'Тест-хмель А', amount: 10.0, minutes: 2 }, { use: 'boil' as const, name: 'Тест-хмель Б', amount: 5.0, minutes: 1 }],
  mash: [{ name: 'Пауза 1', temp: 30.0, minutes: 2 }, { name: 'Пауза 2', temp: 40.0, minutes: 2 }, { name: 'Пауза 3', temp: 50.0, minutes: 2 }],
  boil: { minutes: 3 },
  fermentation: [],
}

describe('шаги из рецепта партии', () => {
  it('подготовка → нагрев → засыпь → паузы → промывка → кипячение → охлаждение → дрожжи', () => {
    const steps = stepsOf(SHORT)
    expect(steps.map(s => s.kind)).toEqual(['prepare', 'heat', 'mash_in', 'rest', 'rest', 'rest', 'sparge', 'boil', 'chill', 'pitch'])
    expect(steps.map(s => s.index)).toEqual([...Array(10).keys()])
    expect(steps[1]).toMatchObject({ temp: 30, key: 'heat-1', watts: null })
    expect(steps[2]!.measures).toEqual(['mash_temp'])
    expect(steps[3]).toMatchObject({ name: 'Пауза 1', temp: 30, minutes: 2, measures: ['ph', 'mash_gravity'] })
    expect(steps[4]!.measures).toEqual(['mash_gravity'])
    expect(steps[6]!.measures).toEqual(['first_wort', 'preboil_volume', 'preboil_gravity'])
    expect(steps[7]).toMatchObject({ minutes: 3, additions: [{ minutes: 2, label: 'Тест-хмель А 10 г' }, { minutes: 1, label: 'Тест-хмель Б 5 г' }] })
    expect(steps[8]).toMatchObject({ temp: null, measures: ['og', 'fermenter_volume'] })
    expect(steps[9]).toMatchObject({ measures: ['pitch_temp'], additions: [], temp: null, minutes: null })
  })

  it('температуру затора пишет пивоварня — на засыпи замера нет; охлаждение — до первого этапа брожения', () => {
    const steps = stepsOf({ ...SHORT, fermentation: [{ temp: 12, days: 7 }] }, true)
    expect(steps[2]!.measures).toEqual([])
    expect(steps.find(s => s.kind === 'chill')!.temp).toBe(12)
  })

  it('без затирания и кипячения — только подготовка, охлаждение и дрожжи; паузы без названия — по номеру', () => {
    expect(stepsOf({}).map(s => s.kind)).toEqual(['prepare', 'chill', 'pitch'])
    expect(stepsOf({ mash: [{ temp: 66, minutes: 60 }] })[3]!.name).toBe('Пауза 1')
  })

  it('подпись закладок — как у сервиса: количество по ruNum, тип вместо пустого названия, вирпул', () => {
    const r = {
      boil: { minutes: 60 },
      hops: [{ use: 'boil' as const, name: 'Magnum', amount: 26.25, minutes: 60 }, { use: 'whirlpool' as const, name: 'Citra', amount: 50, minutes: 20 }],
      miscs: [{ use: 'boil' as const, kind: 'equipment' as const, name: 'Чиллер', minutes: 15 }, { use: 'boil' as const, kind: 'fining' as const, name: ' ', amount: 1000, unit: 'g' as const, minutes: 15 }],
    }
    expect(additionSlots(r).map(s => [s.minutes, s.label])).toEqual([
      [60, 'Magnum 26,25 г'], [15, 'Чиллер, Осветлитель 1000 г'], [0, 'Citra 50 г (вирпул 20 мин)'],
    ])
    expect(additionLabel([])).toBe('Закладка')
  })
})

describe('текущий шаг', () => {
  const ev = (at: number, kind: string, data: Record<string, unknown> | null = null): DeviceEventFact => ({ at, kind, data })

  it('по событиям программы пивоварни; позже по времени — запись пивовара или событие — то и текущий', () => {
    const steps = stepsOf({ mash: [{ temp: 66, minutes: 60 }, { temp: 78, minutes: 10 }], boil: { minutes: 60 } })
    const kinds = steps.map(s => s.kind)
    const events = [ev(1, 'step', { step: 1 }), ev(2, 'alert', { alert: 'malt' }), ev(3, 'alertCleared'), ev(4, 'step', { step: 2 }),
      ev(5, 'alert', { alert: 'mashEnd' }), ev(6, 'alertCleared'), ev(7, 'step', { step: 3 }), ev(8, 'end')]
    const seen = events.map((_, n) => kinds[progress(steps, 0, [], events.slice(0, n + 1)).current])
    expect(seen).toEqual(['heat', 'mash_in', 'rest', 'rest', 'sparge', 'sparge', 'boil', 'chill'])
    const { starts, manual } = progress(steps, 0, [], events)
    expect(starts.get(kinds.indexOf('boil'))).toBe(7)
    expect(manual).toBe(false)
    const byBrewer = progress(steps, 0, [{ at: 9, kind: 'step', value: kinds.indexOf('pitch') }], events)
    expect([byBrewer.current, byBrewer.manual]).toEqual([kinds.indexOf('pitch'), true])
    expect(progress(steps, 0, [{ at: 9, kind: 'pitch' }], events).current).toBe(steps.length - 1)
    expect(progress(steps, 0, [{ at: 9, kind: 'step', value: 42 }]).current).toBe(0)           // такого шага нет — не в счёт
    expect(progress(steps, 0, [], [ev(1, 'alert', { alert: 'другое' }), ev(2, 'step', { step: 0 })]).current).toBe(0)
    expect(progress([], 0, [])).toMatchObject({ current: 0, manual: false })
  })

  it('нагрев своей мощностью — свой шаг программы: её шаг 1 — нагрев, паузы — со второго шага', () => {
    const steps = stepsOf({ mash: [{ temp: 66, minutes: 60, watts: 1500 }, { temp: 78, minutes: 10, watts: 1500 }], heat: { watts: 2500 },
      boil: { minutes: 60, watts: 2500 } })
    const kinds = steps.map(s => s.kind)
    expect(steps[kinds.indexOf('heat')]).toMatchObject({ watts: 2500, own: true })
    const events = [ev(1, 'step', { step: 1 }), ev(2, 'alert', { alert: 'malt' }), ev(3, 'alertCleared'), ev(4, 'step', { step: 2 }),
      ev(5, 'step', { step: 3 }), ev(6, 'alert', { alert: 'mashEnd' }), ev(7, 'alertCleared'), ev(8, 'step', { step: 4 }), ev(9, 'end')]
    const seen = events.map((_, n) => progress(steps, 0, [], events.slice(0, n + 1)).current)
    const rests = kinds.flatMap((k, i) => k === 'rest' ? [i] : [])
    expect(seen.map(i => kinds[i])).toEqual(['heat', 'mash_in', 'rest', 'rest', 'rest', 'sparge', 'sparge', 'boil', 'chill'])
    expect([seen[3], seen[4]]).toEqual(rests)
    const same = stepsOf({ mash: [{ temp: 66, minutes: 60, watts: 2500 }], heat: { watts: 2500 } })
    expect(same.some(s => s.own)).toBe(false)                                                   // мощность как у паузы — шага нет
    expect(same[1]!.watts).toBe(2500)
  })
})

describe('таймеры шагов', () => {
  const steps = stepsOf(SHORT)
  const T0 = 1_800_000_000

  it('пауза: конец через её минуты, дальше — следующий шаг с температурой', () => {
    expect(stepSchedule(steps, 3, T0)).toEqual([{ key: 'step-3', at: T0 + 120, title: 'Пауза 1 — 2 мин прошло', text: 'Дальше — Пауза 2 40 °C' }])
    expect(stepSchedule(steps, 5, T0)[0]!.text).toBe('Дальше — Промывка')
    expect(stepSchedule(steps, 3, null)).toEqual([])
    expect(stepSchedule(steps, 0, T0)).toEqual([])                                              // без таймера
    expect(stepSchedule(steps, 99, T0)).toEqual([])
    const last = [{ kind: 'rest' as const, name: 'Одна', temp: 66, minutes: 5, additions: [] }]
    expect(stepSchedule(last, 0, T0)[0]!.text).toBe('')
  })

  it('кипячение: закладки по времени и конец', () => {
    expect(stepSchedule(steps, 7, T0)).toEqual([
      { key: 'add-7-2', at: T0 + 60, title: 'Закладка: Тест-хмель А 10 г', text: 'за 2 мин до конца' },
      { key: 'add-7-1', at: T0 + 120, title: 'Закладка: Тест-хмель Б 5 г', text: 'за 1 мин до конца' },
      { key: 'step-7', at: T0 + 180, title: 'Кипячение закончено', text: 'Дальше — охлаждение, замеры OG и объёма' },
    ])
    const boil = [{ kind: 'boil' as const, name: 'Кипячение', temp: null, minutes: 60, additions: [{ minutes: 60, label: 'Magnum' }, { minutes: 0, label: 'Чиллер' }, { minutes: 90, label: 'лишняя' }] }]
    expect(stepSchedule(boil, 0, T0).map(r => r.text)).toEqual(['в начале кипячения', 'в конце кипячения', 'Дальше — охлаждение, замеры OG и объёма'])
  })

  it('таймер — только если к шагу перешёл пивовар: программа пивоварни напоминает сама', () => {
    expect(dayTimers(steps, T0, [{ at: T0 + 10, kind: 'step', value: 3 }])).toHaveLength(1)
    expect(dayTimers(steps, T0, [], [{ at: T0 + 10, kind: 'step', data: { step: 1 } }])).toEqual([])
    expect(dayTimers(steps, T0, [])).toEqual([])                                                // подготовка без таймера
  })

  it('что сделать в срок: отметить пришедшее, сказать о свежем; ближайший срок — для проверки ровно к нему', () => {
    const items: Reminder[] = stepSchedule(steps, 7, T0)
    const none = new Set<string>()
    expect(nextReminderAt(items, none, T0)).toBe(T0 + 60)
    expect(nextReminderAt(items, new Set(['add-7-2']), T0 - 1)).toBe(T0 + 120)
    expect(nextReminderAt(items, none, T0 + 180)).toBeNull()
    expect(dueReminders(items, none, T0 + 61, 7200)).toEqual({ remember: ['add-7-2'], notify: [items[0]] })
    expect(dueReminders(items, new Set(['add-7-2']), T0 + 185, 7200).remember).toEqual(['add-7-1', 'step-7'])
    const late = dueReminders(items, none, T0 + 3 * 3600, 7200)                                // сервис стоял — молча
    expect(late).toEqual({ remember: ['add-7-2', 'add-7-1', 'step-7'], notify: [] })
    const silent = dueReminders([{ ...items[0]!, silent: true }], none, T0 + 61, 7200)
    expect(silent).toEqual({ remember: ['add-7-2'], notify: [] })
  })
})
