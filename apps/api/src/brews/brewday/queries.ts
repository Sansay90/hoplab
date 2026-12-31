// SQL варочного дня для планировщика: идущие дни с рецептом партии, их переходы и события, отработанные напоминания,
// брошенные дни. Прав и HTTP здесь нет.
import { and, asc, eq, exists, gte, inArray, isNotNull, isNull, lt, max, ne, not, or, sql } from 'drizzle-orm'
import { brewEntries, brewReminders, brews, events, readings } from '../../db/schema'
import type { Db } from '../../db'

type BrewRow = typeof brews.$inferSelect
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

/** Переходы пивовара к шагам у партий ids — по времени. */
export async function stepEntries(db: Db, ids: string[]) {
  if (!ids.length) return []
  return db.select({ brewId: brewEntries.brewId, at: brewEntries.at, kind: brewEntries.kind, value: brewEntries.value })
    .from(brewEntries).where(and(inArray(brewEntries.brewId, ids), inArray(brewEntries.kind, ['step', 'pitch'])))
    .orderBy(asc(brewEntries.at), asc(brewEntries.createdAt))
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

/** Брошенные дни: начаты раньше before, день идёт, ведёт пивовар. */
export async function staleDays(db: Db, before: Date) {
  return db.select(DAY_COLUMNS).from(brews).where(and(isNull(brews.dayEndedAt), lt(brews.startedAt, before), byBrewer))
}

/** Программа пивоварни «идёт», начата раньше before, а замеров от неё с before нет — агент пропал; last — время
 *  последнего замера партии. */
export async function lostDays(db: Db, before: Date) {
  const fresh = db.select({ one: sql`1` }).from(readings).where(and(eq(readings.brewId, brews.id), gte(readings.at, before)))
  const last = db.select({ at: max(readings.at) }).from(readings).where(eq(readings.brewId, brews.id))
  return db.select({ ...DAY_COLUMNS, last: sql<Date | null>`(${last})`.mapWith(brews.startedAt) }).from(brews)
    .where(and(isNull(brews.dayEndedAt), lt(brews.startedAt, before), ne(brews.source, 'manual'), eq(brews.status, 'running'),
      not(exists(fresh))))
}

/** Закрыть дни одной транзакцией: каждый — только если ещё идёт. Вернуть закрытые. */
export async function closeDays(db: Db, patches: { id: string; patch: DayPatch }[]) {
  if (!patches.length) return []
  return db.transaction(async (tx) => {
    const closed: { brewId: string; userId: string }[] = []
    for (const { id, patch } of patches) {
      const [row] = await tx.update(brews).set(patch).where(and(eq(brews.id, id), isNull(brews.dayEndedAt)))
        .returning({ brewId: brews.id, userId: brews.userId })
      if (row) closed.push(row)
    }
    return closed
  })
}
