// Напоминания о брожении: что пора, без повторов, старое — молча (service/tests/test_reminders.py — в части правил;
// сквозные проходы с базой, лентой и push — apps/api/test/reminders.test.ts). Тексты и ключи по общим примерам —
// test/shared/reminder-cases.test.ts.
import { describe, expect, it } from 'vitest'
import {
  conditionText, FERMENT_LATE, fermentDue, fermentPlanSchema, fermentReminders, fermentReminderStart, gravityText, ruFixed,
  watchesFerment,
} from '../src'
import type { PlanIn, ReminderFact } from '../src'

const DAY = 86400
const T = 1_790_000_000
const plan: PlanIn = {
  fermentation: [{ name: 'Основное', temp: 18, days: 7 }, { name: 'Дображивание', temp: 20, days: 3 }],
  dryHops: [{ day: 4, items: ['Citra 100 г', 'Simcoe 50 г'] }],
}

/** Проход планировщика в now: что отметить и о чём сказать; отмеченное копится в done. */
function pass(p: PlanIn, entries: ReminderFact[], done: Set<string>, now: number) {
  const due = fermentDue(p, T, entries, done, now)
  for (const key of due.remember) done.add(key)
  return due
}

describe('напоминания о брожении', () => {
  it('по плану: сухое на 4-й день, следующий этап; без повторов (test_reminders_follow_the_plan)', () => {
    const done = new Set<string>()
    const entries = [{ kind: 'pitch', at: T }]
    expect(pass(plan, entries, done, T + DAY).notify).toEqual([])
    expect(pass(plan, entries, done, T + 3 * DAY + 3600).notify.map(r => r.title)).toEqual(['Сухое охмеление'])
    expect(pass(plan, entries, done, T + 3 * DAY + 7200).remember).toEqual([])
    const [stage] = pass(plan, entries, done, T + 7 * DAY + 3600).notify
    expect(stage).toMatchObject({ key: 'stage-1', title: 'Пора: Дображивание', text: '20 °C, 3 дн.' })
  })

  it('опоздание больше 12 ч — ключ отмечается, но молча (test_old_plan_is_skipped_and_push_follows_setting)', () => {
    const done = new Set<string>()
    const now = T + 9 * DAY
    const due = pass(plan, [], done, now)
    expect(due.remember).toEqual(['dry-4', 'stage-1'])                  // прошедшее — отмечено
    expect(due.notify).toEqual([])                                      // и молча
    expect(pass(plan, [], done, T + 10 * DAY + 600).notify.map(r => r.key)).toEqual(['end'])
    expect(now - (T + 7 * DAY)).toBeGreaterThan(FERMENT_LATE)
    expect(T + 10 * DAY + 600 - (T + 10 * DAY)).toBeLessThanOrEqual(FERMENT_LATE)
  })

  it('этап, начатый по факту, отмечается молча (test_stage_by_fact_shifts_the_rest)', () => {
    const three: PlanIn = { fermentation: [...plan.fermentation!, { name: 'Холодное осветление', temp: 4, days: 3 }] }
    const done = new Set<string>()
    const entries = [{ kind: 'pitch', at: T }, { kind: 'stage', at: T + 5 * DAY, value: 1 }]
    const early = pass(three, entries, done, T + 5 * DAY + 600)
    expect(early).toEqual({ remember: ['stage-1'], notify: [] })
    expect(pass(three, entries, done, T + 8 * DAY + 600).notify.map(r => r.title)).toEqual(['Пора: Холодное осветление'])
  })

  it('пора замерить — раз в сутки брожения (test_slowdown_and_measure_reminders)', () => {
    const lager: PlanIn = { og: 1.05, fermentation: [{ name: 'Основное', temp: 12, days: 5, until: 'gravity', gravity: 1.024 }] }
    const done = new Set<string>()
    expect(pass(lager, [], done, T + 5 * DAY + 600).notify.map(r => r.key)).toEqual(['measure-5'])
    expect(pass(lager, [], done, T + 5 * DAY + 1200).remember).toEqual([])
    expect(pass(lager, [], done, T + 6 * DAY + 600).notify.map(r => r.key)).toEqual(['measure-6'])
  })

  it('начало брожения — первая задача дрожжей, иначе конец варочного дня', () => {
    expect(fermentReminderStart([], T)).toBe(T)
    expect(fermentReminderStart([{ kind: 'pitch', at: T + 50 }, { kind: 'pitch', at: T + 10 }, { kind: 'og', at: T }], T + 99)).toBe(T + 10)
  })

  it('за какими партиями следим: день позади, не старше 120 дней, не в будущем, не разлита и не вылита', () => {
    const now = T + 10 * DAY
    expect(watchesFerment({ startedAt: T, dayEndedAt: T }, false, now)).toBe(true)
    expect(watchesFerment({ startedAt: T, dayEndedAt: null }, false, now)).toBe(false)
    expect(watchesFerment({ startedAt: T, dayEndedAt: T }, true, now)).toBe(false)
    expect(watchesFerment({ startedAt: now - 121 * DAY, dayEndedAt: T }, false, now)).toBe(false)
    expect(watchesFerment({ startedAt: now + 60, dayEndedAt: T }, false, now)).toBe(false)
  })

  it('тексты: плотность — со знаками, как на сайте; условие этапа', () => {
    expect(gravityText(1.024)).toBe('1,024 (6,1 °P)')
    expect(ruFixed(1.0625, 3)).toBe('1,062')                             // ровно посередине — к чётному, как у Python
    expect(ruFixed(6, 1)).toBe('6,0')
    expect(conditionText({ temp: 12, days: 5, until: 'gravity', gravity: 1.02 })).toBe('до 1,020 (5,1 °P)')
    expect(conditionText({ temp: 12, days: 5, until: 'gravity', gravity: 1.02 }, 1.021)).toBe('до 1,021 (5,3 °P)')
    expect(conditionText({ temp: 12, days: 5, until: 'gravity' })).toBe('до плотности')
    expect(conditionText({ temp: 12, days: 4, until: 'fg' })).toBe('до конечной плотности')
    expect(conditionText({ temp: 12, days: 2.5 })).toBe('2,5 дн.')
  })

  it('план из базы: читается по схеме; чужое — не план', () => {
    expect(fermentPlanSchema.safeParse({ ...plan, volume: 20 }).success).toBe(true)
    expect(fermentPlanSchema.safeParse({ fermentation: [{ temp: '18' }] }).success).toBe(false)
    expect(fermentReminders(null, T, [], T + DAY)).toEqual([])
  })
})
