import { describe, expect, it } from 'vitest'
import { fmtMinutes, fmtNumber, plural, ruNum } from '../src'

describe('форматирование', () => {
  it('число по-русски', () => {
    expect(fmtNumber(5.256, 2, ' кг')).toBe('5,26 кг')
    expect(fmtNumber(1234.5)).toBe('1\u00A0235')       // разряды — неразрывным пробелом
    expect(fmtNumber(0, 1, ' л')).toBe('0 л')
    expect(fmtNumber(null, 1, ' л')).toBe('—')
  })

  it('число для текстов сервиса — как %g у Python', () => {
    expect(ruNum(75.25)).toBe('75,25')
    expect(ruNum(1000)).toBe('1000')                    // без разрядов
    expect(ruNum(3.5)).toBe('3,5')
    expect(ruNum(1 / 3)).toBe('0,333333')              // шесть значащих
    expect(ruNum(13.4, 1)).toBe('13,4')
    expect(ruNum(66, 1)).toBe('66')                     // хвостовые нули — прочь
    expect(ruNum(62.25, 1)).toBe('62,2')                // ровно посередине — к чётному, как round() у Python
    expect(ruNum(0.00001)).toBe('1e-05')               // %g: порядок меньше −4 — экспонентой
    expect(ruNum(100, 0)).toBe('100')                  // digits = 0 — нули не обрезать
    expect(ruNum(-0)).toBe('-0')
  })

  it('минуты', () => {
    expect(fmtMinutes(45)).toBe('45 мин')
    expect(fmtMinutes(60)).toBe('1 ч')
    expect(fmtMinutes(70)).toBe('1 ч 10 мин')
  })

  it.each([
    [0, 'шагов'], [1, 'шаг'], [2, 'шага'], [4, 'шага'], [5, 'шагов'], [11, 'шагов'], [12, 'шагов'], [14, 'шагов'],
    [21, 'шаг'], [22, 'шага'], [111, 'шагов'], [101, 'шаг'],
  ])('%i %s', (n, word) => {
    expect(plural(n, 'шаг', 'шага', 'шагов')).toBe(word)
  })
})
