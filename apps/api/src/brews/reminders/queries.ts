// SQL напоминаний о брожении: партии в брожении, их записи и отработанные ключи; занять пришедшие напоминания
// под замком партии. Прав и HTTP здесь нет.
import { and, asc, eq, gte, inArray, isNotNull, lte, not, sql } from 'drizzle-orm'
import { brewEntries, brewReminders, brews } from '../../db/schema'
import { boundedTransaction } from '../../db'
import type { Db, DbOrTx, Tx } from '../../db'

/** Разлито или вылито — за брожением больше не следим. */
const CLOSING = ['package', 'dumped']

const closedBrew = () =>
  sql`exists (select 1 from ${brewEntries} where ${brewEntries.brewId} = ${brews.id} and ${inArray(brewEntries.kind, CLOSING)})`

const BREW_COLUMNS = {
  id: brews.id, userId: brews.userId, name: brews.name, plan: brews.plan, startedAt: brews.startedAt, dayEndedAt: brews.dayEndedAt,
}
export type FermentBrew = { id: string; userId: string; name: string; plan: Record<string, unknown> | null; startedAt: Date; dayEndedAt: Date | null }

/** Партии, за брожением которых следим: с планом, варочный день позади, начаты между since и now, не разлиты и не
 *  вылиты (как Reminders.due у Python). */
export async function fermentingBrews(db: Db, since: Date, now: Date): Promise<FermentBrew[]> {
  return db.select(BREW_COLUMNS).from(brews).where(and(
    sql`jsonb_typeof(${brews.plan}) = 'object'`, isNotNull(brews.dayEndedAt), gte(brews.startedAt, since), lte(brews.startedAt, now),
    not(closedBrew()),
  ))
}

export type FactRow = { brewId: string; at: Date; kind: string; value: number | null; text: string | null; createdAt: Date }

/** Записи журнала видов kinds у партий ids — по времени, затем по времени записи. */
export async function factsOf(db: DbOrTx, ids: string[], kinds: readonly string[]): Promise<FactRow[]> {
  if (!ids.length) return []
  return db.select({
    brewId: brewEntries.brewId, at: brewEntries.at, kind: brewEntries.kind, value: brewEntries.value, text: brewEntries.text,
    createdAt: brewEntries.createdAt,
  }).from(brewEntries).where(and(inArray(brewEntries.brewId, ids), inArray(brewEntries.kind, [...kinds])))
    .orderBy(asc(brewEntries.at), asc(brewEntries.createdAt), asc(brewEntries.id))
}

/** Отработанные ключи напоминаний у партий ids. */
export async function remindedKeys(db: DbOrTx, ids: string[]) {
  if (!ids.length) return []
  return db.select({ brewId: brewReminders.brewId, key: brewReminders.key }).from(brewReminders).where(inArray(brewReminders.brewId, ids))
}

/** Партия под замком: строка, разлита ли или вылита, записи и отработанные ключи — свежие, после замка. */
export interface LockedBrew {
  brew: FermentBrew
  closed: boolean
  facts: FactRow[]
  done: string[]
}

/** Занять пришедшие напоминания партии: строка партии — под замок (запись в журнал, розлив и второй проход тем
 *  временем ждут), decide(свежее состояние) решает, какие ключи отметить и молча ли; вставка в brew_reminders
 *  on conflict do nothing — занятые кем-то ключи не вернутся; inside(tx, занятые ключи) — в той же транзакции
 *  (уведомления). Вернуть занятые ключи. */
export async function claimDue(db: Db, brewId: string, sentAt: Date, kinds: readonly string[],
  decide: (locked: LockedBrew) => { key: string; silent: boolean }[], inside: (tx: Tx, keys: string[]) => Promise<void>) {
  return boundedTransaction(db, async (tx) => {
    const [brew] = await tx.select(BREW_COLUMNS).from(brews).where(eq(brews.id, brewId)).for('update')
    if (!brew) return []
    const [closing] = await tx.select({ one: sql`1` }).from(brewEntries)
      .where(and(eq(brewEntries.brewId, brewId), inArray(brewEntries.kind, CLOSING))).limit(1)
    const [facts, done] = [await factsOf(tx, [brewId], kinds), await remindedKeys(tx, [brewId])]
    const rows = decide({ brew, closed: !!closing, facts, done: done.map(d => d.key) })
    if (!rows.length) return []
    const taken = await tx.insert(brewReminders).values(rows.map(r => ({ brewId, key: r.key, sentAt, silent: r.silent })))
      .onConflictDoNothing().returning({ key: brewReminders.key })
    const keys = taken.map(t => t.key)
    if (keys.length) await inside(tx, keys)
    return keys
  })
}
