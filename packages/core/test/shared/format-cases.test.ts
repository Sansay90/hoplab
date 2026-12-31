// Числа в текстах — ровно как ru_num у сервиса (shared/format-cases.json): %g и round() Python, ровно посередине — к
// чётному по точному значению double (62.25 → «62,2», а не «62,3», как дал бы toFixed).
import { describe, expect, it } from 'vitest'
import { ruNum } from '../../src'
import formatCases from '../../../../shared/format-cases.json'

interface FormatCase { name: string; value: number; digits: number | null; expected: string }

describe('числа в текстах — как у сервиса (shared/format-cases.json)', () => {
  it.each((formatCases as FormatCase[]).map(c => [c.name, c] as const))('%s', (_, c) => {
    expect(ruNum(c.value, c.digits ?? undefined)).toBe(c.expected)
  })
})
