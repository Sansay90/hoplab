// SQL раздела «пивоварня»: агенты и их токены, пивоварни, журнал (показания и события). Без прав и HTTP.
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm'
import type { Db, DbOrTx, Tx } from '../db'
import { agents, devices, events, readings, users } from '../db/schema'
import type { DeviceLimits } from './protocol'

/** Одна транзакция: несколько записей одного сообщения агента (событие + партия) — вместе или никак. timeoutMs —
 *  statement_timeout внутри неё: зависший запрос не держит журнал пивоварни (и остановку сервиса) бесконечно. */
export function inTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>, timeoutMs?: number): Promise<T> {
  return db.transaction(async (tx) => {
    // SET не принимает параметров — число проверено, в SQL идёт только оно
    if (timeoutMs !== undefined) await tx.execute(sql.raw(`set local statement_timeout = ${Math.max(1, Math.round(timeoutMs))}`))
    return fn(tx)
  })
}

// ── агенты ────────────────────────────────────────────────────────────────────

export interface AgentRow {
  id: string
  userId: string
  name: string
}

export async function agentByTokenHash(db: DbOrTx, tokenHash: string): Promise<AgentRow | undefined> {
  const [row] = await db.select({ id: agents.id, userId: agents.userId, name: agents.name })
    .from(agents).where(eq(agents.tokenHash, tokenHash)).limit(1)
  return row
}

export async function touchAgent(db: DbOrTx, agentId: string, at: Date) {
  await db.update(agents).set({ lastSeenAt: at }).where(eq(agents.id, agentId))
}

export async function insertAgent(db: DbOrTx, row: { userId: string; name: string; tokenHash: string }) {
  await db.insert(agents).values(row)
}

export function agentsOfUser(db: DbOrTx, userId: string) {
  return db.select({ name: agents.name, lastSeenAt: agents.lastSeenAt }).from(agents)
    .where(eq(agents.userId, userId)).orderBy(asc(agents.createdAt), asc(agents.id))
}

export async function userIdByEmail(db: DbOrTx, email: string): Promise<string | undefined> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  return row?.id
}

/** Не больше двух пользователей — понять, единственный ли он. */
export async function someUserIds(db: DbOrTx): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users).limit(2)
  return rows.map(r => r.id)
}

// ── пивоварни ─────────────────────────────────────────────────────────────────

export interface NewDevice {
  userId: string
  agentId: string
  tuyaId: string
  name: string
  model: string | null
  limits: DeviceLimits | null
}

/** Пивоварня по tuyaId и отметка последней записанной записи её агента. created — заведена этим вызовом. */
export interface DeviceRow {
  id: string
  userId: string
  agentSession: string | null
  agentSeq: number
  created: boolean
}

/** Завести пивоварню, если её ещё нет (по tuyaId): id новой или null — уже заведена (чья — решает вызывающий). Чужую
 *  вставку того же tuyaId ждёт до её commit. */
export async function insertDeviceIfAbsent(tx: Tx, input: NewDevice) {
  const [created] = await tx.insert(devices).values(input).onConflictDoNothing({ target: devices.tuyaId }).returning({ id: devices.id })
  return created?.id ?? null
}

/** Пивоварня по tuyaId и отметка последней записанной записи её агента. */
export async function deviceByTuyaId(db: DbOrTx, tuyaId: string) {
  const [found] = await db.select({
    id: devices.id, userId: devices.userId, agentSession: devices.agentSession, agentSeq: devices.agentSeq,
  }).from(devices).where(eq(devices.tuyaId, tuyaId)).limit(1)
  return found ?? null
}

/** Агент представился: пивоварня — за ним, модель и ограничения из hello (пустые не затирают известные). */
export async function helloDevice(db: DbOrTx, deviceId: string, fields: { agentId: string; model?: string | null; limits?: DeviceLimits | null }) {
  await db.update(devices).set({
    agentId: fields.agentId,
    ...fields.model != null && { model: fields.model },
    ...fields.limits != null && { limits: fields.limits },
  }).where(eq(devices.id, deviceId))
}

/** Отметка «записано всё до seq этого запуска агента» — в той же транзакции, что и запись. */
export async function saveSeq(db: DbOrTx, deviceId: string, session: string, seq: number) {
  await db.update(devices).set({ agentSession: session, agentSeq: seq }).where(eq(devices.id, deviceId))
}

/** Пустые значения не затирают известные. */
export async function updateDevice(db: DbOrTx, deviceId: string, fields: { model?: string | null; limits?: DeviceLimits | null }) {
  const set: Partial<typeof devices.$inferInsert> = {}
  if (fields.model != null) set.model = fields.model
  if (fields.limits != null) set.limits = fields.limits
  if (Object.keys(set).length) await db.update(devices).set(set).where(eq(devices.id, deviceId))
}

export async function deviceLimits(db: DbOrTx, deviceId: string) {
  const [row] = await db.select({ limits: devices.limits }).from(devices).where(eq(devices.id, deviceId)).limit(1)
  return row?.limits ?? null
}

/** Пивоварня, которой управляет сайт: пока у пользователя она одна — последняя заведённая. */
export async function latestDeviceOf(db: DbOrTx, userId: string): Promise<string | undefined> {
  const [row] = await db.select({ id: devices.id }).from(devices).where(eq(devices.userId, userId))
    .orderBy(desc(devices.createdAt)).limit(1)
  return row?.id
}

// ── журнал ────────────────────────────────────────────────────────────────────

export type ReadingRow = typeof readings.$inferInsert
export type EventRow = typeof events.$inferInsert

export async function insertReadings(db: DbOrTx, rows: ReadingRow[]) {
  if (rows.length) await db.insert(readings).values(rows)
}

export async function insertEvent(db: DbOrTx, row: EventRow) {
  await db.insert(events).values(row)
}

export function readingsSince(db: DbOrTx, deviceId: string, since: Date) {
  return db.select({ at: readings.at, temp: readings.temp, target: readings.target }).from(readings)
    .where(and(eq(readings.deviceId, deviceId), gte(readings.at, since))).orderBy(asc(readings.at), asc(readings.id))
}

export function latestEvents(db: DbOrTx, deviceId: string, limit: number) {
  return db.select({ at: events.at, kind: events.kind, text: events.text, data: events.data }).from(events)
    .where(eq(events.deviceId, deviceId)).orderBy(desc(events.at), desc(events.id)).limit(limit)
}
