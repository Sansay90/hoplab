import { describe, expect, it } from 'vitest'
import { rangePosition, styleByKey, styleKey, styleLabel, styleOf, STYLES } from '~/utils/styles'
import { dots } from './fixtures'

describe('стили BJCP', () => {
  it('справочник загружен, стиль рецепта ищется по коду и названию', () => {
    expect(STYLES.length).toBeGreaterThan(100)
    expect(styleOf({ code: '5B', name: 'Kölsch' })?.name).toBe('Kölsch')
    expect(styleOf({ code: '5B', name: 'Кёльш' })?.name).toBe('Kölsch')   // название не из справочника — по коду
    expect(styleOf({ code: 'нет такого', name: '' })).toBeNull()
    expect(styleOf({ code: null, name: 'свой' })).toBeNull()
    expect(styleOf(null)).toBeNull()
  })

  it('ключи стилей не повторяются, по ключу находится тот же стиль', () => {
    expect(new Set(STYLES.map(styleKey)).size).toBe(STYLES.length)
    for (const s of STYLES) expect(styleByKey(styleKey(s))).toBe(s)
    expect(styleByKey(undefined)).toBeNull()
  })

  it('21B Specialty IPA: у самого стиля рамок нет, у подстиля — свои', () => {
    expect(styleOf({ code: '21B', name: 'Specialty IPA' })?.ebc).toBeNull()
    expect(styleOf({ code: '21B', name: 'нет такого подстиля' })?.name).toBe('Specialty IPA')
    const red = styleOf({ code: '21B', name: 'Specialty IPA: Red IPA' })
    expect(red?.ebc).toEqual([22, 33])
    expect(red?.ibu).toEqual([40, 70])
    expect(styleOf({ code: '21B', name: 'Specialty IPA: Black IPA' })?.ebc).toEqual([49, 79])
  })

  it('положение относительно рамок', () => {
    expect(rangePosition(1.04, [1.044, 1.05])).toBe('low')
    expect(rangePosition(1.047, [1.044, 1.05])).toBe('in')
    expect(rangePosition(1.05, [1.044, 1.05])).toBe('in')
    expect(rangePosition(1.06, [1.044, 1.05])).toBe('high')
    expect(rangePosition(null, [1.044, 1.05])).toBeNull()
    expect(rangePosition(1.05, null)).toBeNull()
  })

  it('подпись стиля', () => {
    expect(styleLabel({ code: '5B', name: 'Kölsch' })).toBe(dots('5B · Kölsch'))
    expect(styleLabel({ code: null, name: ' хмельной лагер ' })).toBe('Авторский: хмельной лагер')
    expect(styleLabel({ name: '' })).toBe('Авторский рецепт')
    expect(styleLabel(null)).toBe('Стиль не выбран')
  })
})
