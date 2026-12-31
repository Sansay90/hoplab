// Проверка рецепта при сохранении (service/app/recipes/program.py, calc.py): без мощности, показатели, закладки, программа.
import { describe, expect, it } from 'vitest'
import { checkBoilItems, checkProgram, checkRecipe, deviceProgram, recipeSchema, targetsOf, withoutWatts } from '../src'
import { LIMITS } from './fixtures'

const recipe = (over: Record<string, unknown> = {}) => recipeSchema.parse({ name: 'Тест', ...over })

describe('withoutWatts', () => {
  it('мощность убрана с пауз, кипячения и нагрева; остальное как было', () => {
    const r = recipe({
      mash: [{ temp: 65, minutes: 60, watts: 2000 }],
      boil: { minutes: 60, watts: 2500 },
      heat: { watts: 1500 },
    })
    const plain = withoutWatts(r)
    expect(plain.mash).toEqual([{ name: null, temp: 65, minutes: 60, watts: null }])
    expect(plain.boil).toEqual({ minutes: 60, watts: null })
    expect(plain.heat).toBeNull()
    expect(r.mash[0]?.watts).toBe(2000) // исходный не тронут
    expect(withoutWatts(recipe()).boil).toBeNull()
  })
})

describe('targetsOf', () => {
  it('считает по ингредиентам; без объёма — пусто', () => {
    const r = recipe({
      batch: { volume: 30, efficiency: 75 },
      fermentables: [{ name: 'Pilsner', amount: 6, ebc: 3.5 }],
      yeasts: [{ name: 'W-34/70', attenuation: 80 }],
    })
    const t = targetsOf(r)
    expect(t.og).toBeGreaterThan(1.045)
    expect(t.og).toBeLessThan(1.05)
    expect(Object.keys(t).sort()).toEqual(['abv', 'ebc', 'fg', 'og'])
    expect(targetsOf(recipe())).toEqual({})
  })

  it('бесконечность не сохраняется', () => {
    const r = recipe({ batch: { volume: 1e-320 }, boil: { minutes: 60 }, hops: [{ name: 'Citra', alpha: 12, amount: 30, minutes: 60 }] })
    expect(targetsOf(r)).toEqual({})
  })
})

describe('checkBoilItems', () => {
  it('закладка без кипячения, без времени и за пределами кипячения — отказ с текстом', () => {
    const hop = { name: 'Citra', use: 'boil' as const, minutes: 30 }
    expect(checkBoilItems(recipe({ hops: [hop] }))).toBe('«Citra» — на кипячении, а кипячения в программе нет')
    expect(checkBoilItems(recipe({ boil: { minutes: 60 }, hops: [{ ...hop, minutes: null }] })))
      .toBe('«Citra»: укажите, за сколько минут до конца кипячения')
    expect(checkBoilItems(recipe({ boil: { minutes: 60 }, hops: [{ ...hop, minutes: 90 }] })))
      .toBe('«Citra» за 90 мин — кипячение длится 60 мин')
    expect(checkBoilItems(recipe({ boil: { minutes: 60 }, miscs: [{ use: 'boil', minutes: -1 }] })))
      .toBe('«закладка» за -1 мин — кипячение длится 60 мин')
  })

  it('хмель и добавки без use — на кипячении, засыпь — в заторе; вирпул и сухое охмеление не проверяются', () => {
    expect(checkBoilItems({ hops: [{ name: 'A' }] })).toBe('«A» — на кипячении, а кипячения в программе нет')
    expect(checkBoilItems({ fermentables: [{ name: 'Солод' }] })).toBeNull()
    expect(checkBoilItems({ fermentables: [{ name: 'Сахар', use: 'boil', minutes: 10 }], boil: { minutes: 60 } })).toBeNull()
    expect(checkBoilItems(recipe({ hops: [{ use: 'whirlpool' }, { use: 'dry_hop' }] }))).toBeNull()
  })
})

describe('checkProgram', () => {
  it('нет программы', () => {
    expect(checkProgram(recipe(), LIMITS)).toBe('в рецепте нет программы: ни пауз, ни кипячения')
  })

  it('число шагов, температура, длительность, мощность, число таймеров', () => {
    const mash = (n: number) => Array.from({ length: n }, () => ({ temp: 65, minutes: 10 }))
    expect(checkProgram(recipe({ mash: mash(9), boil: { minutes: 60 } }), LIMITS)).toBe('шагов должно быть 1…9, а не 10')
    expect(checkProgram(recipe({ mash: [{ temp: 120, minutes: 10 }] }), LIMITS)).toBe('шаг 1: температура 120 вне 20…100 °C')
    expect(checkProgram(recipe({ mash: [{ temp: 65, minutes: 0 }] }), LIMITS)).toBe('шаг 1: длительность 0 мин')
    expect(checkProgram(recipe({ mash: [{ temp: 65, minutes: 10, watts: 150 }] }), LIMITS))
      .toBe('шаг 1: мощность 150 W — нужно 100…2500 кратно 100')
    expect(checkProgram(recipe({ mash: [{ temp: 65, minutes: 10, watts: 3000 }] }), LIMITS)).toContain('мощность 3000 W')
    expect(checkProgram(recipe({ mash: [{ temp: 65, minutes: 10, watts: 50 }] }), { ...LIMITS, maxWatts: null }))
      .toBe('шаг 1: мощность 50 W — нужно 100…∞ кратно 100')
    expect(checkProgram(recipe({ mash: [{ temp: 65, minutes: 10, watts: 1500 }], boil: { minutes: 60 } }), LIMITS)).toBeNull()
    const hops = [5, 10, 15].map(minutes => ({ use: 'boil' as const, minutes }))
    expect(checkProgram(recipe({ boil: { minutes: 60 }, hops }), { ...LIMITS, maxAdditions: 2 })).toBe('больше 2 времён закладок на кипячении')
  })

  it('температура кипячения не проверяется', () => {
    expect(checkProgram(recipe({ boil: { minutes: 60 } }), { ...LIMITS, maxTemp: 90 })).toBeNull()
  })
})

describe('checkRecipe', () => {
  it('сначала закладки, потом программа; без программы — можно', () => {
    expect(checkRecipe(recipe(), LIMITS)).toBeNull()
    expect(checkRecipe(recipe({ hops: [{ name: 'A' }] }), LIMITS)).toContain('«A»')
    expect(checkRecipe(recipe({ mash: [{ temp: 120, minutes: 10 }] }), LIMITS)).toContain('температура 120')
  })

  it('название обязательно: пустое и из одних пробелов — отказ, первым', () => {
    expect(checkRecipe(recipe({ name: '' }), LIMITS)).toBe('нужно название рецепта')
    expect(checkRecipe(recipe({ name: ' \t ', hops: [{ name: 'A' }] }), LIMITS)).toBe('нужно название рецепта')
    expect(checkRecipe(recipe({ name: ' Ж ' }), LIMITS)).toBeNull()
    // читать сохранённый раньше документ с пустым названием схема по-прежнему может
    expect(recipeSchema.parse({ name: '' }).name).toBe('')
  })
})

describe('программа для агента (deviceProgram, build_program у Python)', () => {
  const limits = { maxSteps: 9, maxAdditions: 9, minTemp: 20, maxTemp: 100, boilTemp: 100.1, minWatts: 100, maxWatts: 2500, wattsStep: 100 }
  const r = {
    name: 'Пиво',
    mash: [{ name: 'Осахаривание', temp: 66, minutes: 60, watts: 2000 }, { name: null, temp: 78, minutes: 10, watts: null }],
    boil: { minutes: 60, watts: null },
    hops: [{ use: 'boil' as const, name: 'Magnum', amount: 20, minutes: 60 }, { use: 'boil' as const, name: 'Citra', amount: 30, minutes: 10 }],
  }

  it('шаги, таймеры и закладки; шагу без мощности — потолок модели; кипячение — 100 °C', () => {
    const out = deviceProgram('rid', r, 'bid', limits)
    expect(out).toEqual({ program: {
      recipeId: 'rid', brewId: 'bid', name: 'Пиво',
      steps: [
        { name: 'Осахаривание', temp: 66, minutes: 60, watts: 2000, boil: false },
        { name: null, temp: 78, minutes: 10, watts: 2500, boil: false },
        { name: 'Кипячение', temp: 100, minutes: 60, watts: 2500, boil: true },
      ],
      timers: [10],
      slots: [
        { minutes: 60, label: 'Magnum 20 г', items: [{ minutes: 60, kind: 'hop', name: 'Magnum', amount: 20, unit: 'g', whirlpool: null }] },
        { minutes: 10, label: 'Citra 30 г', items: [{ minutes: 10, kind: 'hop', name: 'Citra', amount: 30, unit: 'g', whirlpool: null }] },
      ],
    } })
  })

  it('свой нагрев — шаг перед первой паузой; отказы — текстом', () => {
    const heated = deviceProgram('rid', { ...r, heat: { watts: 1500 } }, null, limits)
    expect('program' in heated && heated.program.steps[0]).toEqual({ name: 'Нагрев', temp: 66, minutes: 1, watts: 1500, boil: false })
    expect(deviceProgram('rid', r, null, { ...limits, maxWatts: null })).toEqual({ error: 'мощность ТЭНа не задана, а потолок мощности пивоварни ещё неизвестен' })
    expect(deviceProgram('rid', { ...r, mash: [{ temp: 66, minutes: 60, watts: 2600 }] }, null, limits)).toEqual({ error: 'шаг 1: мощность 2600 W — нужно 100…2500 кратно 100' })
    expect(deviceProgram('rid', { ...r, hops: [{ use: 'boil' as const, name: 'X', minutes: 90 }] }, null, limits)).toEqual({ error: '«X» за 90 мин — кипячение длится 60 мин' })
    expect(deviceProgram('rid', { name: '' }, null, limits)).toEqual({ error: 'в рецепте нет программы: ни пауз, ни кипячения' })
  })
})
