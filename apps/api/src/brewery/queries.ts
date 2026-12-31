// SQL раздела «пивоварня»: агенты и их токены, пивоварни, журнал (показания и события). Без прав и HTTP.
import { SYSTEM_DEFAULTS } from '@hoplab/core'
import { and, asc, desc, eq, gte, isNull } from 'drizzle-orm'
import type { Db, Tx } from '../db'
import { agents, devices, equipment, events, readings, users } from '../db/schema'
import type { DeviceLimits } from './protocol'

/** Пул или транзакция: запросы одинаковые. */
type Conn = Db | Tx

/** Одна транзакция: несколько записей одного сообщения агента (событие + партия) — вместе или никак. */
export function inTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(fn)
}

// ── агенты ────────────────────────────────────────────────────────────────────

export interface AgentRow {
  id: string
  userId: string
  name: string
}

export async function agentByTokenHash(db: Conn, tokenHash: string): Promise<AgentRow | undefined> {
  const [row] = await db.select({ id: agents.id, userId: agents.userId, name: agents.name })
    .from(agents).where(eq(agents.tokenHash, tokenHash)).limit(1)
  return row
}

export async function touchAgent(db: Conn, agentId: string, at: Date) {
  await db.update(agents).set({ lastSeenAt: at }).where(eq(agents.id, agentId))
}

export async function insertAgent(db: Conn, row: { userId: string; name: string; tokenHash: string }) {
  await db.insert(agents).values(row)
}

export function agentsOfUser(db: Conn, userId: string) {
  return db.select({ name: agents.name, lastSeenAt: agents.lastSeenAt }).from(agents)
    .where(eq(agents.userId, userId)).orderBy(asc(agents.createdAt), asc(agents.id))
}

export async function userIdByEmail(db: Conn, email: string): Promise<string | undefined> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  return row?.id
}

/** Не больше двух пользователей — понять, единственный ли он. */
export async function someUserIds(db: Conn): Promise<string[]> {
  const rows = await db.select({ id: users.id }).from(users).limit(2)
  return rows.map(r => r.id)
}

// ── пивоварни ─────────────────────────────────────────────────────────────────

export interface AttachInput {
  tuyaId: string
  name: string
  model: string | null
  limits: DeviceLimits | null
}

/** Пивоварня агента: завести или привязать к нему (как DeviceStore.attach в devices.py). Новая пивоварня сразу
 *  становится оборудованием пивовара — как attach_device в equipment.py: заранее добавленное «Easy Brew» без
 *  пивоварни получает её, иначе заводится новое со средними цифрами, основным — если основного ещё нет.
 *  Возвращает id пивоварни или 'foreign' — она заведена у другого пользователя.
 *  Оборудование пишется здесь, пока нет раздела «оборудование» (шаг 3): тогда — его функцией в той же транзакции. */
export function attachDevice(db: Db, agent: AgentRow, input: AttachInput): Promise<string | 'foreign'> {
  return db.transaction(async (tx) => {
    const [found] = await tx.select().from(devices).where(eq(devices.tuyaId, input.tuyaId)).for('update').limit(1)
    if (found && found.userId !== agent.userId) return 'foreign'
    if (found) {
      await tx.update(devices).set({
        agentId: agent.id,
        model: input.model ?? found.model,
        limits: input.limits ?? found.limits,
      }).where(eq(devices.id, found.id))
      return found.id
    }
    const [created] = await tx.insert(devices).values({
      userId: agent.userId, agentId: agent.id, tuyaId: input.tuyaId, name: input.name, model: input.model,
      limits: input.limits,
    }).returning({ id: devices.id })
    if (!created) throw new Error('пивоварня не записалась')
    await attachEquipment(tx, agent.userId, created.id, input.name)
    return created.id
  })
}

async function attachEquipment(tx: Tx, userId: string, deviceId: string, name: string) {
  // замок на пользователя: правки основной системы — по одной (lock_user в equipment.py)
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update')
  const [free] = await tx.select({ id: equipment.id }).from(equipment)
    .where(and(eq(equipment.userId, userId), eq(equipment.kind, 'easybrew'), isNull(equipment.deviceId)))
    .orderBy(asc(equipment.createdAt)).limit(1)
  if (free) {
    await tx.update(equipment).set({ deviceId }).where(eq(equipment.id, free.id))
    return
  }
  const [main] = await tx.select({ id: equipment.id }).from(equipment)
    .where(and(eq(equipment.userId, userId), eq(equipment.main, true))).limit(1)
  await tx.insert(equipment).values({
    userId, deviceId, name: name || 'Easy Brew', kind: 'easybrew', main: !main,
    efficiency: SYSTEM_DEFAULTS.efficiency ?? null, evaporation: SYSTEM_DEFAULTS.evaporation ?? null,
  })
}

/** Пустые значения не затирают известные. */
export async function updateDevice(db: Conn, deviceId: string, fields: { model?: string | null; limits?: DeviceLimits | null }) {
  const set: Partial<typeof devices.$inferInsert> = {}
  if (fields.model != null) set.model = fields.model
  if (fields.limits != null) set.limits = fields.limits
  if (Object.keys(set).length) await db.update(devices).set(set).where(eq(devices.id, deviceId))
}

export async function deviceLimits(db: Conn, deviceId: string) {
  const [row] = await db.select({ limits: devices.limits }).from(devices).where(eq(devices.id, deviceId)).limit(1)
  return row?.limits ?? null
}

/** Пивоварня, которой управляет сайт: пока у пользователя она одна — последняя заведённая. */
export async function latestDeviceOf(db: Conn, userId: string): Promise<string | undefined> {
  const [row] = await db.select({ id: devices.id }).from(devices).where(eq(devices.userId, userId))
    .orderBy(desc(devices.createdAt)).limit(1)
  return row?.id
}

// ── журнал ────────────────────────────────────────────────────────────────────

export type ReadingRow = typeof readings.$inferInsert
export type EventRow = typeof events.$inferInsert

export async function insertReadings(db: Conn, rows: ReadingRow[]) {
  if (rows.length) await db.insert(readings).values(rows)
}

export async function insertEvent(db: Conn, row: EventRow) {
  await db.insert(events).values(row)
}

export function readingsSince(db: Conn, deviceId: string, since: Date) {
  return db.select({ at: readings.at, temp: readings.temp, target: readings.target }).from(readings)
    .where(and(eq(readings.deviceId, deviceId), gte(readings.at, since))).orderBy(asc(readings.at), asc(readings.id))
}

export function latestEvents(db: Conn, deviceId: string, limit: number) {
  return db.select({ at: events.at, kind: events.kind, text: events.text, data: events.data }).from(events)
    .where(eq(events.deviceId, deviceId)).orderBy(desc(events.at), desc(events.id)).limit(limit)
}
