// Варочный день для планировщика (спецификация — service/app/brewery/brewday.py: BrewDayTimers, close_stale; ticker.py):
// что и когда должно сработать. Сам планировщик, уведомления, push и поток SSE — вторая часть шага 5 плана: ему
// останется звать эти функции по времени (проход раз в 30 с, как у Python, а к сроку — ровно в nextBrewDayAt) и
// сразу после записи «step» (brewDayTimers с id партии).
//
// Таймер только напоминает — конец паузы, закладка на кипячении (ключи step-N, add-N-M), если к шагу перешёл пивовар;
// программа пивоварни напоминает сама. Брошенный варочный день — без дрожжей и «закончить» дольше DAY_SPAN после
// начала — кончается сам: к брожению; программа «идёт», а от пивоварни ни одного замера за DAY_SPAN — агент пропал и
// не вернётся закрыть варку: она прервана.
import { BREWDAY_LATE, DAY_SPAN, dayTimers, dueReminders, endDay, nextReminderAt, PROGRESS_EVENTS, recipeSchema, stepsOf } from '@hoplab/core'
import type { DeviceEventFact, EntryFact, Reminder } from '@hoplab/core'
import type { Deps } from '../../deps'
import type { BrewChange } from '../device'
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
 *  программа «идёт», а замеров от пивоварни за DAY_SPAN нет — прервана в последний замер. Вернуть закрытые. */
export async function closeStaleDays(deps: Store, now: Date): Promise<BrewChange[]> {
  const before = new Date(now.getTime() - DAY_SPAN * 1000)
  const [stale, lost] = await Promise.all([q.staleDays(deps.db, before), q.lostDays(deps.db, before)])
  const patches: { id: string; patch: DayPatch }[] = stale.map(b => ({
    id: b.id, patch: patchOf(endDay(dayStateOf(b), unix(b.endedAt ?? b.startedAt)))!,
  }))
  for (const b of lost) {
    const ended = b.last ?? b.startedAt
    patches.push({ id: b.id, patch: { status: 'stopped', endedAt: ended, ...patchOf(endDay({ ...dayStateOf(b), status: 'stopped' }, unix(ended))) } })
  }
  // шаг 5Б: опубликовать brew каждой закрытой партии (streams.brew в BrewDayTimers.tick)
  return q.closeDays(deps.db, patches)
}
