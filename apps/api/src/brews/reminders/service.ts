// Напоминания по партиям — на сайте и push (спецификация — service/app/brewery/reminders.py, brewday.py, ticker.py):
// о брожении по плану (remindFerment, проход раз в 5 мин) и таймеры варочного дня (remindBrewDay, раз в 30 с, к сроку
// и сразу после записи «step»). Что и когда пора — правила core (fermentDue; dayTimers — через раздел brewday); здесь —
// чтение, однократная отметка и уведомления.
//
// Отработанные ключи — brew_reminders: журнал, а не очередь. Каждое напоминание занимается в транзакции под замком
// партии с перепроверкой по свежему состоянию, вставка — on conflict do nothing, и в той же транзакции пишется
// уведомление: одновременные проходы и перезапуск не дают дублей, а уведомление без отметки (и наоборот) не остаётся.
// Опоздавшее больше срока (брожение — 12 ч, варочный день — 2 ч: варку записали задним числом или сервис стоял) и
// «молча» (этап начат по факту, сухое уже записано) — отмечается без уведомления (silent). Вкладкам — notice, на
// устройства — push по настройке pushBrews: сразу после commit каждой партии (announceNotices), чтобы сбой или
// остановка на следующей партии не съели уже записанное. Транзакции — с lock_timeout и statement_timeout. Сбой у одной партии не мешает остальным —
// проход доделывается и бросает в конце (журнал планировщика).
import { FERMENT_FACTS, FERMENT_SCAN_DAYS, fermentDue, fermentPlanSchema, watchesFerment } from '@hoplab/core'
import type { Reminder, ReminderFact } from '@hoplab/core'
import type { Deps } from '../../deps'
import { publishBrew } from '../../events'
import { announceNotices, createNotices } from '../../notifications'
import type { CreatedNotice, NewNotice } from '../../notifications'
import { brewDayTimers, claimBrewDayReminder, closeStaleDays } from '../brewday'
import * as q from './queries'
import type { FactRow, FermentBrew } from './queries'

type Store = Pick<Deps, 'db' | 'events' | 'pusher'>

const DAY_MS = 86_400_000
const unix = (date: Date) => date.getTime() / 1000

/** Уведомление-напоминание по партии: в ленте — заголовок и текст, push — «заголовок — «партия»», метка tag-id (новое
 *  напоминание той же партии заменяет прежнее на устройстве), по нажатию — страница партии. */
function brewNotice(brew: { id: string; userId: string; name: string }, r: Reminder, tag: 'brew' | 'brewday'): NewNotice {
  return {
    userId: brew.userId, kind: 'brew', brewId: brew.id, data: { title: r.title, text: r.text },
    push: { title: `${r.title} — «${brew.name}»`, body: r.text, tag: `${tag}-${brew.id}`, url: `/brews/${brew.id}` },
  }
}

const facts = (rows: FactRow[]): ReminderFact[] =>
  rows.map(e => ({ kind: e.kind, at: unix(e.at), value: e.value, text: e.text, createdAt: unix(e.createdAt) }))

/** Что пора по брожению партии: ключи отметить (молча ли) и напоминания, о которых сказать. Партия больше не в
 *  брожении или план не читается — ничего. */
function dueOf(brew: FermentBrew, rows: FactRow[], done: Iterable<string>, closed: boolean, now: Date) {
  const plan = fermentPlanSchema.safeParse(brew.plan)
  const span = { startedAt: unix(brew.startedAt), dayEndedAt: brew.dayEndedAt ? unix(brew.dayEndedAt) : null }
  if (!plan.success || span.dayEndedAt === null || !watchesFerment(span, closed, unix(now))) return { remember: [], notify: [] }
  return fermentDue(plan.data, span.dayEndedAt, facts(rows), new Set(done), unix(now))
}

/** Сбой у одной партии не мешает остальным: проход идёт дальше, а в конце бросает собранное (в журнал планировщика). */
function rethrow(failures: unknown[]) {
  if (failures.length === 1) throw failures[0]
  if (failures.length) throw new AggregateError(failures, `сбой у ${failures.length} партий`)
}

function group<T extends { brewId: string }>(rows: T[]) {
  const out = new Map<string, T[]>()
  for (const row of rows) out.set(row.brewId, [...(out.get(row.brewId) ?? []), row])
  return out
}

/** Проход напоминаний о брожении в now: по каждой партии, где что-то пора, — занять ключи и записать уведомления
 *  одной транзакцией, после commit — вкладкам и push. Вернуть, сколько уведомлений создано. */
export async function remindFerment(deps: Store, now: Date) {
  const brews = await q.fermentingBrews(deps.db, new Date(now.getTime() - FERMENT_SCAN_DAYS * DAY_MS), now)
  const ids = brews.map(b => b.id)
  const [rows, reminded] = await Promise.all([q.factsOf(deps.db, ids, FERMENT_FACTS), q.remindedKeys(deps.db, ids)])
  const byBrew = group(rows)
  const done = group(reminded)
  let created = 0
  const failures: unknown[] = []
  for (const brew of brews) {
    try {
      const known = (done.get(brew.id) ?? []).map(r => r.key)
      if (!dueOf(brew, byBrew.get(brew.id) ?? [], known, false, now).remember.length) continue
      let notify: Reminder[] = []
      let current = brew
      let mine: CreatedNotice[] = []
      // под замком — заново по свежему состоянию: запись, розлив или второй проход тем временем
      const keys = await q.claimDue(deps.db, brew.id, now, FERMENT_FACTS, (locked) => {
        const due = dueOf(locked.brew, locked.facts, locked.done, locked.closed, now)
        current = locked.brew
        notify = due.notify
        const loud = new Set(notify.map(r => r.key))
        return due.remember.map(key => ({ key, silent: !loud.has(key) }))
      }, async (tx, taken) => {
        const fresh = notify.filter(r => taken.includes(r.key))
        mine = await createNotices(tx, fresh.map(r => brewNotice(current, r, 'brew')))
      })
      if (keys.length) {
        announceNotices(deps, mine)                       // сразу после commit партии, не в конце прохода
        created += mine.length
      }
    } catch (e) {
      failures.push(e)
    }
  }
  rethrow(failures)
  return created
}

/** Проход таймеров варочного дня в now (brewId — только эта партия, сразу после записи «step»): без brewId сначала
 *  закрываются брошенные дни (вкладкам — brew), затем каждое пришедшее напоминание текущего шага занимается
 *  однократно, с уведомлением в той же транзакции; после commit — вкладкам и push. Вернуть, сколько уведомлений
 *  создано. */
export async function remindBrewDay(deps: Store, now: Date, brewId?: string) {
  if (!brewId) for (const c of await closeStaleDays(deps, now)) publishBrew(deps.events, c.userId, c.brewId)
  let created = 0
  const failures: unknown[] = []
  for (const due of await brewDayTimers(deps, now, brewId)) {
    const brew = { id: due.brewId, userId: due.userId, name: due.name }
    try {
      for (const key of due.remember) {
        let mine: CreatedNotice[] = []
        const claimed = await claimBrewDayReminder(deps, due.brewId, key, now, async (tx, reminder, notify) => {
          mine = notify ? await createNotices(tx, [brewNotice(brew, reminder, 'brewday')]) : []
        })
        if (claimed) {
          announceNotices(deps, mine)
          created += mine.length
        }
      }
    } catch (e) {
      failures.push(e)
    }
  }
  rethrow(failures)
  return created
}
