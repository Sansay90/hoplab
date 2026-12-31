import { describe, expect, it } from 'vitest'
import { clampNumberInput, formatNumberInput, parseNumberInput, stepNumberInput } from '~/utils/numberInput'

describe('числовое поле', () => {
  it('разбор: запятая и точка, пробелы, пусто — null, мусор — undefined', () => {
    expect(parseNumberInput('5,25')).toBe(5.25)
    expect(parseNumberInput(' 5.25 ')).toBe(5.25)
    expect(parseNumberInput('1 200')).toBe(1200)
    expect(parseNumberInput('-3')).toBe(-3)
    expect(parseNumberInput(',5')).toBe(0.5)
    expect(parseNumberInput('')).toBeNull()
    expect(parseNumberInput('  ')).toBeNull()
    expect(parseNumberInput('5,2,1')).toBeUndefined()
    expect(parseNumberInput('abc')).toBeUndefined()
  })

  it('вид: по-русски, без разрядов, не больше digits знаков; null — пусто', () => {
    expect(formatNumberInput(5.25, 2)).toBe('5,25')
    expect(formatNumberInput(1200.456, 1)).toBe('1200,5')
    expect(formatNumberInput(7)).toBe('7')
    expect(formatNumberInput(null)).toBe('')
    expect(formatNumberInput(Number.NaN)).toBe('')
  })

  it('вид с fixed: знаков не меньше fixed, но не больше digits (fixed больше digits — fixed)', () => {
    expect(formatNumberInput(1.05, 3, 3)).toBe('1,050')
    expect(formatNumberInput(0, 1, 1)).toBe('0,0')
    expect(formatNumberInput(-2, 1, 1)).toBe('-2,0')
    expect(formatNumberInput(12.25, 1, 1)).toBe('12,3')
    expect(formatNumberInput(5, 0, 2)).toBe('5,00')
    expect(formatNumberInput(null, 1, 1)).toBe('')
  })

  it('пределы и округление', () => {
    expect(clampNumberInput(150, { min: 0, max: 100 })).toBe(100)
    expect(clampNumberInput(-1, { min: 0 })).toBe(0)
    expect(clampNumberInput(1.256, { digits: 2 })).toBe(1.26)
    expect(clampNumberInput(1000, {})).toBe(1000)
  })

  it('шаг кнопками: от текущего, от min у пустого, без хвостов дробей', () => {
    expect(stepNumberInput(5, 1, { step: 1 })).toBe(6)
    expect(stepNumberInput(0.1, 1, { step: 0.2, digits: 1 })).toBe(0.3)
    expect(stepNumberInput(null, 1, { min: 10, step: 5 })).toBe(15)
    expect(stepNumberInput(null, -1, {})).toBe(-1)
    expect(stepNumberInput(100, 1, { max: 100 })).toBe(100)
  })
})
