// Напоминания о брожении — как у сервиса (shared/reminder-cases.json; Python — reminders.py, schedule).
import { describe, it } from 'vitest'
import type { PlanIn, ReminderFact } from '../../src'
import { fermentReminders } from '../../src'
import reminderCases from '../../../../shared/reminder-cases.json'
import { same } from './helpers'

interface ReminderCase {
  name: string
  plan: PlanIn
  start: number
  now: number
  entries: ReminderFact[]
  expected: unknown
}

describe('напоминания о брожении — как у сервиса (shared/reminder-cases.json)', () => {
  it.each((reminderCases as unknown as ReminderCase[]).map(c => [c.name, c] as const))('%s', (_, c) => {
    const got = fermentReminders(c.plan, c.start, c.entries, c.now)
    same(got.map(r => ({ key: r.key, at: r.at, title: r.title, text: r.text, silent: r.silent })), c.expected)
  })
})
