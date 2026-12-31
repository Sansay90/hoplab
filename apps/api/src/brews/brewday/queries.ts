// SQL варочного дня для планировщика: идущие дни с рецептом партии, их переходы и события, отработанные напоминания,
// брошенные дни. Прав и HTTP здесь нет.
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, max, ne, or, sql } from 'drizzle-orm'
import { brewEntries, brewReminders, brews, events, readings } from '../../db/schema'
import { boundedTransaction } from '../../db'
import type { Db, Tx } from '../../db'

export type BrewRow = typeof brews.$inferSelect
export type DayPatch = Partial<Pick<BrewRow, 'dayEndedAt' | 'status' | 'endedAt'>>

/** Без пивоварни — или программа пивоварни не идёт: тогда день ведёт пивовар (идущую программу ведёт она). */
const byBrewer = or(eq(brews.source, 'manual'), ne(brews.status, 'running'))

/** Идущие варочные дни с рецептом партии, начатые не раньше since, которые ведёт пивовар; brewId — только этот. */
export async function openDays(db: Db, since: Date, brewId?: string) {
  return db.select({ id: brews.id, userId: brews.userId, name: brews.name, startedAt: brews.startedAt, batchRecipe: brews.batchRecipe })
    .from(brews)
    .where(and(isNull(brews.dayEndedAt), isNotNull(brews.batchRecipe), gte(brews.startedAt, since), byBrewer,
      ...(brewId ? [eq(brews.id, brewId)] : [])))
}

export type StepEntry = { brewId: string; at: Date; kind: string; value: number | null }
export type ProgressEvent = { brewId: string | null; at: Date; kind: string; data: Record<string, unknown> | null }

/** Переходы пивовара к шагам у партий ids — по времени. */
export async function stepEntries(db: Db, ids: string[]) {
  if (!ids.length) return []
  return db.select({ brewId: brewEntries.brewId, at: brewEntries.at, kind: brewEntries.kind, value: brewEntries.value })
    .from(brewEntries).where(and(inArray(brewEntries.brewId, ids), inArray(brewEntries.kind, ['step', 'pitch'])))
    .orderBy(asc(brewEntries.at), asc(brewEntries.createdAt), asc(brewEntries.id))
}

/** События пивоварни видов kinds у партий ids — по времени. */
export async function progressEvents(db: Db, ids: string[], kinds: readonly string[]) {
  if (!ids.length) return []
  return db.select({ brewId: events.brewId, at: events.at, kind: events.kind, data: events.data }).from(events)
    .where(and(inArray(events.brewId, ids), inArray(events.kind, [...kinds]))).orderBy(asc(events.at), asc(events.id))
}

/** Отработанные ключи напоминаний у партий ids. */
export async function remindedKeys(db: Db, ids: string[]) {
  if (!ids.length) return []
  return db.select({ brewId: brewReminders.brewId, key: brewReminders.key }).from(brewReminders).where(inArray(brewReminders.brewId, ids))
}

const DAY_COLUMNS = {
  id: brews.id, userId: brews.userId, source: brews.source, status: brews.status, startedAt: brews.startedAt,
  dayEndedAt: brews.dayEndedAt, endedAt: brews.endedAt,
}

/** Состояние партии для закрытия: день, исход, есть ли замеры пивоварни с before и время последнего. */
export type StaleState = Pick<BrewRow, keyof typeof DAY_COLUMNS> & { fresh: boolean; last: Date | null }

/** Закрыть брошенные варочные дни и пропавшие программы одной транзакцией. Кандидаты (день идёт и начат раньше
 *  before, а ведёт его пивовар; программа пивоварни «идёт» и начата раньше before — даже если день уже закончен) —
 *  под замок по возрастанию id (порядок, как у всех, кто берёт несколько партий); затем у каждой — свежее состояние
 *  новым запросом (виден и пришедший, пока ждали замок, замер или конец программы) и decide. Вернуть закрытые. */
export async function closeStale(db: Db, before: Date, decide: (b: StaleState) => DayPatch | null) {
  return boundedTransaction(db, async (tx) => {
    const candidates = await tx.select({ id: brews.id }).from(brews)
      .where(and(lt(brews.startedAt, before), or(
        and(isNull(brews.dayEndedAt), byBrewer),
        and(ne(brews.source, 'manual'), eq(brews.status, 'running')),
      )))
      .orderBy(asc(brews.id)).for('update')
    const closed: { brewId: string; userId: string }[] = []
    for (const { id } of candidates) {
      const [b] = await tx.select(DAY_COLUMNS).from(brews).where(eq(brews.id, id))
      if (!b) continue
      const [fresh] = await tx.select({ one: sql`1` }).from(readings).where(and(eq(readings.brewId, id), gte(readings.at, before))).limit(1)
      const [last] = await tx.select({ at: max(readings.at) }).from(readings).where(eq(readings.brewId, id))
      const patch = decide({ ...b, fresh: !!fresh, last: last?.at ?? null })
      if (!patch) continue
      await tx.update(brews).set(patch).where(eq(brews.id, id))
      closed.push({ brewId: id, userId: b.userId })
    }
    return closed
  })
}

/** Занять ключ напоминания партии — один раз: партия под замком (переход к шагу или конец дня тем временем не
 *  проскочат), allowed(партия, её переходы и события) — напоминание всё ещё актуально, вставка в brew_reminders
 *  on conflict do nothing — ключ ещё свободен (row — когда и молча ли, спрашивается после allowed); занят —
 *  inside(tx) в той же транзакции (уведомление). false — не занят. */
export async function claimReminder(db: Db, brewId: string, key: string, row: () => { sentAt: Date; silent: boolean },
  allowed: (brew: BrewRow, entries: StepEntry[], happened: ProgressEvent[]) => boolean, kinds: readonly string[],
  inside?: (tx: Tx) => Promise<void>) {
  return boundedTransaction(db, async (tx) => {
    const [brew] = await tx.select().from(brews).where(eq(brews.id, brewId)).for('update')
    if (!brew) return false
    const entries = await tx.select({ brewId: brewEntries.brewId, at: brewEntries.at, kind: brewEntries.kind, value: brewEntries.value })
      .from(brewEntries).where(and(eq(brewEntries.brewId, brewId), inArray(brewEntries.kind, ['step', 'pitch'])))
      .orderBy(asc(brewEntries.at), asc(brewEntries.createdAt), asc(brewEntries.id))
    const happened = await tx.select({ brewId: events.brewId, at: events.at, kind: events.kind, data: events.data }).from(events)
      .where(and(eq(events.brewId, brewId), inArray(events.kind, [...kinds]))).orderBy(asc(events.at), asc(events.id))
    if (!allowed(brew, entries, happened)) return false
    const [taken] = await tx.insert(brewReminders).values({ brewId, key, ...row() }).onConflictDoNothing().returning({ key: brewReminders.key })
    if (!taken) return false
    await inside?.(tx)
    return true
  })
}
