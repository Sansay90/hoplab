// Варочный день для планировщика (спецификация — service/app/brewery/brewday.py: BrewDayTimers, close_stale; ticker.py):
// что и когда должно сработать. Сам планировщик, уведомления, push и поток SSE — вторая часть шага 5 плана: ему
// останется звать эти функции по времени (проход раз в 30 с, как у Python, а к сроку — ровно в nextBrewDayAt) и
// сразу после записи «step» (brewDayTimers с id партии).
//
// Таймер только напоминает — конец паузы, закладка на кипячении (ключи step-N, add-N-M), если к шагу перешёл пивовар;
// программа пивоварни напоминает сама. Брошенный варочный день — без дрожжей и «закончить» дольше DAY_SPAN после
// начала — кончается сам: к брожению; программа «идёт», а от пивоварни ни одного замера за DAY_SPAN — агент пропал и
// не вернётся закрыть варку: она прервана.
import {
  BREWDAY_LATE, DAY_SPAN, dayTimers, dueReminders, endDay, MANUAL, nextReminderAt, PROGRESS_EVENTS, recipeSchema, stepsOf,
} from '@hoplab/core'
import type { DeviceEventFact, EntryFact, Reminder } from '@hoplab/core'
import type { Tx } from '../../db'
import type { Deps } from '../../deps'
import { parseId } from '../../ids'
import type { BrewChange } from '../../brewery'
import { dayStateOf, patchOf } from '../logbook'
import * as q from './queries'
import type { DayPatch } from './queries'

type Store = Pick<Deps, 'db'>

const unix = (date: Date) => date.getTime() / 1000

function group<T extends { brewId: string | null }>(rows: T[]) {
  const out = new Map<string, T[]>()
  for (const row of rows) if (row.brewId) out.set(row.brewId, [...(out.get(row.brewId) ?? []), row])
  return out
}

/** Все напоминания текущего шага идущих варочных дней, которые ведёт пивовар, и уже отработанные ключи. */
async function timers(deps: Store, now: Date, brewId?: string) {
  const brews = await q.openDays(deps.db, new Date(now.getTime() - DAY_SPAN * 1000), brewId)
  const ids = brews.map(b => b.id)
  const [entries, events, reminded] = await Promise.all([
    q.stepEntries(deps.db, ids), q.progressEvents(deps.db, ids, PROGRESS_EVENTS), q.remindedKeys(deps.db, ids),
  ])
  const byEntries = group(entries)
  const byEvents = group(events)
  const done = group(reminded)
  return brews.flatMap((b) => {
    const recipe = recipeSchema.safeParse(b.batchRecipe)
    if (!recipe.success) return []
    const facts: EntryFact[] = (byEntries.get(b.id) ?? []).map(e => ({ at: unix(e.at), kind: e.kind, value: e.value }))
    const happened: DeviceEventFact[] = (byEvents.get(b.id) ?? []).map(e => ({ at: unix(e.at), kind: e.kind, data: e.data }))
    return [{
      brew: b,
      items: dayTimers(stepsOf(recipe.data), unix(b.startedAt), facts, happened),
      done: new Set((done.get(b.id) ?? []).map(r => r.key)),
    }]
  })
}

/** Что пора сделать с таймерами в now (brewId — только эта партия): по каждой партии — ключи, которые отметить
 *  отработанными (remember), и напоминания, о которых сказать (notify: уведомление на сайте и push). Опоздание больше
 *  BREWDAY_LATE — молча. Партии, где делать нечего, не попадают. */
export async function brewDayTimers(deps: Store, now: Date, brewId?: string) {
  const out: { brewId: string; userId: string; name: string; remember: string[]; notify: Reminder[] }[] = []
  for (const { brew, items, done } of await timers(deps, now, brewId)) {
    const { remember, notify } = dueReminders(items, done, unix(now), BREWDAY_LATE)
    if (remember.length) out.push({ brewId: brew.id, userId: brew.userId, name: brew.name, remember, notify })
  }
  // шаг 5Б: записать уведомления notify и ключи remember (brew_reminders, sent_at, silent) одной транзакцией,
  // опубликовать notice в поток и отправить push тем, кто их хочет (ticker.py, Ticker.tick и _push)
  return out
}

/** Ближайший срок ещё не отработанного таймера позже now — проснуться ровно к нему, чтобы push пришёл вместе со звуком
 *  на странице; null — ждать обычного прохода. */
export async function nextBrewDayAt(deps: Store, now: Date) {
  const times = (await timers(deps, now)).flatMap(t => nextReminderAt(t.items, t.done, unix(now)) ?? [])
  return times.length ? new Date(Math.min(...times) * 1000) : null
}

/** Закрыть брошенные варочные дни (старше DAY_SPAN): день кончился, когда кончилась программа, иначе — в день варки;
 *  программа «идёт», а замеров от пивоварни за DAY_SPAN нет — агент пропал: она прервана в последний замер (и тогда,
 *  когда день уже закончен задачей дрожжей, — иначе партия осталась бы «идущей» навсегда), день — если ещё шёл — тоже.
 *  Решение — по состоянию под замком, в той же транзакции, что и запись: свежий замер или конец программы, пришедший
 *  тем временем, программу не остановит и не перепишет. Вернуть закрытые. */
export async function closeStaleDays(deps: Store, now: Date): Promise<BrewChange[]> {
  const before = new Date(now.getTime() - DAY_SPAN * 1000)
  const closed = await q.closeStale(deps.db, before, (b): DayPatch | null => {
    if (b.source !== MANUAL && b.status === 'running') {
      if (b.fresh) return null                                     // пивоварня ещё пишет — агент жив
      const ended = b.last ?? b.startedAt
      return { status: 'stopped', endedAt: ended, ...patchOf(endDay({ ...dayStateOf(b), status: 'stopped' }, unix(ended))) }
    }
    if (b.dayEndedAt !== null || b.startedAt >= before) return null
    return patchOf(endDay(dayStateOf(b), unix(b.endedAt ?? b.startedAt)))
  })
  // шаг 5Б: опубликовать brew каждой закрытой партии (streams.brew в BrewDayTimers.tick)
  return closed
}

/** Занять напоминание варочного дня key партии brewId — однократно и только пока оно актуально (день идёт, ведёт его
 *  пивовар, текущий шаг тот же, срок пришёл): под замком партии, в одной транзакции со вставкой ключа в brew_reminders
 *  (on conflict do nothing — периодический проход и проверка сразу после «step» не займут его дважды). Занято —
 *  inside(tx, напоминание, сказать ли) в той же транзакции: там планировщик (шаг 5Б) создаст уведомление; опоздание
 *  больше BREWDAY_LATE — ключ занимается молча (notify: false). null — не занято. SSE и push — после commit. */
export async function claimBrewDayReminder(deps: Store, brewId: string, key: string, now: Date,
  inside?: (tx: Tx, reminder: Reminder, notify: boolean) => Promise<void>) {
  const id = parseId(brewId)
  if (!id) return null
  const at = unix(now)
  let found: Reminder | undefined
  const allowed = (brew: q.BrewRow, entries: q.StepEntry[], happened: q.ProgressEvent[]) => {
    const recipe = brew.batchRecipe ? recipeSchema.safeParse(brew.batchRecipe) : null
    if (brew.dayEndedAt !== null || !recipe?.success || (brew.source !== MANUAL && brew.status === 'running')) return false
    if (unix(brew.startedAt) < at - DAY_SPAN) return false
    const items = dayTimers(stepsOf(recipe.data), unix(brew.startedAt),
      entries.map(e => ({ at: unix(e.at), kind: e.kind, value: e.value })),
      happened.map(e => ({ at: unix(e.at), kind: e.kind, data: e.data })))
    found = items.find(r => r.key === key && r.at <= at)
    return found !== undefined
  }
  const notify = () => !!found && at - found.at <= BREWDAY_LATE && !found.silent
  const claimed = await q.claimReminder(deps.db, id, key, { sentAt: now, silent: false }, allowed, PROGRESS_EVENTS,
    inside && (tx => inside(tx, found!, notify())))
  return claimed && found ? { reminder: found, notify: notify() } : null
}
