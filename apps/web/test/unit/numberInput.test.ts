import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import { useNumberField } from '~/composables/useNumberField'
import { clampNumberInput, formatNumberInput, parseNumberInput, roundNumberInput, stepNumberInput } from '~/utils/numberInput'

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

  it('округление — одно правило для вида и значения: по десятичной записи, половина — от нуля', () => {
    for (const [v, d, want, shown] of [
      [-0.15, 1, -0.2, '-0,2'], [1.005, 2, 1.01, '1,01'], [0.25, 1, 0.3, '0,3'], [2.5, 0, 3, '3'], [-2.5, 0, -3, '-3'],
      [1.0449, 2, 1.04, '1,04'], [-0.04, 1, 0, '0'], [1e-7, 2, 0, '0'], [123.456, 1, 123.5, '123,5'],
    ] as const) {
      expect(roundNumberInput(v, d)).toBe(want)
      expect(clampNumberInput(v, { digits: d })).toBe(want)
      expect(formatNumberInput(v, d)).toBe(shown)
      // что видно в поле, то и сохраняется
      expect(parseNumberInput(formatNumberInput(v, d))).toBe(want)
    }
    expect(Object.is(roundNumberInput(-0.04, 1), 0)).toBe(true)      // без «−0»
  })

  it('шаг не прилипает к сетке: 0,25 при шаге 0,5 остаётся 0,25 и шагает в 0,75', () => {
    expect(clampNumberInput(0.25, { step: 0.5, digits: 2 })).toBe(0.25)
    expect(stepNumberInput(0.25, 1, { step: 0.5, digits: 2 })).toBe(0.75)
    expect(stepNumberInput(-0.1, -1, { step: 0.1, digits: 1 })).toBe(-0.2)
  })
})

describe('числовое поле: модель и ввод', () => {
  const field = (start: number | null, o = {}) => {
    const model = ref<number | null>(start)
    return { model, f: useNumberField(model, () => ({ min: 0, max: 30, digits: 1, ...o })) }
  }

  it('пока набирают, модель прежняя; ввод закончен — в пределах и округлённое', () => {
    const { model, f } = field(18)
    f.input('2')                          // начали «20» — задержались после «2»
    expect(model.value).toBe(18)
    f.input('20')
    expect(model.value).toBe(18)
    f.commit()
    expect(model.value).toBe(20)
    expect(f.text.value).toBe('20')
    f.input('45,26')
    f.commit()                            // выше max — max
    expect(model.value).toBe(30)
    expect(f.text.value).toBe('30')
    f.input('-0,15')
    f.commit()                            // ниже min — min
    expect(model.value).toBe(0)
  })

  it('пусто — null, мусор — прежнее значение; required — пустым не бывает', () => {
    const { model, f } = field(5)
    f.input('abc'); f.commit()
    expect(model.value).toBe(5)
    expect(f.text.value).toBe('5')
    f.input(''); f.commit()
    expect(model.value).toBeNull()
    const r = field(5, { required: true })
    r.f.input(''); r.f.commit()
    expect(r.model.value).toBe(5)
  })

  it('значение снаружи не перебивает набираемый текст, а после commit — показывается', async () => {
    const { model, f } = field(null)
    f.input('1')
    model.value = null                    // ответ сервиса: замер записан, поле очистить
    await nextTick()
    expect(f.text.value).toBe('1')
    f.input('12,5'); f.commit()
    expect(model.value).toBe(12.5)
    await nextTick()
    model.value = null
    await nextTick()
    expect(f.text.value).toBe('')
  })

  it('шаг стрелкой посреди набора — от набранного', () => {
    const { model, f } = field(10, { step: 0.5 })
    f.input('12')
    f.nudge(1)
    expect(model.value).toBe(12.5)
    expect(f.text.value).toBe('12,5')
    f.nudge(-1)
    expect(model.value).toBe(12)
  })
})
