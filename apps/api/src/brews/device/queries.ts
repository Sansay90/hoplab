// SQL партий с пивоварни: то, что журнал пивоварни (хаб) делает с партиями. Всё — в транзакции записи сообщения
// агента (tx хаба). Порядок замков: строка пивоварни (for no key update — сообщения одной пивоварни идут по одному
// и между процессами), потом строки партий (по возрастанию id, если их несколько) — HTTP-переходы партии берут только
// строку партии, так что циклов ожидания нет. Прав и HTTP здесь нет.
import { and, asc, eq, inArray, notInArray } from 'drizzle-orm'
import { brews, devices } from '../../db/schema'
import type { Tx } from '../../db'

export type NewDeviceBrew = typeof brews.$inferInsert

/** Замок на строку пивоварни до конца транзакции: записи о её партиях — по одной. */
export async function lockDevice(tx: Tx, deviceId: string) {
  await tx.select({ id: devices.id }).from(devices).where(eq(devices.id, deviceId)).for('no key update')
}

/** Партия этой пивоварни (любого исхода) под замком на чтение (её не удалят до конца транзакции); нет — null. */
export async function brewOfDevice(tx: Tx, deviceId: string, id: string) {
  const [row] = await tx.select({ id: brews.id, userId: brews.userId }).from(brews)
    .where(and(eq(brews.id, id), eq(brews.deviceId, deviceId))).for('share')
  return row ?? null
}

/** Партия по id под замком на запись; нет — null. */
export async function lockBrew(tx: Tx, id: string) {
  const [row] = await tx.select().from(brews).where(eq(brews.id, id)).for('update')
  return row ?? null
}

/** Новая партия; id уже занят (тот же старт из другого процесса) — false. */
export async function insertBrew(tx: Tx, values: NewDeviceBrew & { id: string }) {
  const [row] = await tx.insert(brews).values(values).onConflictDoNothing({ target: brews.id }).returning({ id: brews.id })
  return !!row
}

export async function updateBrew(tx: Tx, id: string, values: Partial<NewDeviceBrew>) {
  await tx.update(brews).set(values).where(eq(brews.id, id))
}

/** Идущие программы пивоварни, кроме keep, — прерваны в at; под замком по возрастанию id. Вернуть закрытые. */
export async function stopBrews(tx: Tx, deviceId: string, keep: string[], at: Date) {
  const where = and(eq(brews.deviceId, deviceId), eq(brews.status, 'running'), ...(keep.length ? [notInArray(brews.id, keep)] : []))
  const rows = await tx.select({ id: brews.id, userId: brews.userId }).from(brews).where(where).orderBy(asc(brews.id)).for('update')
  if (!rows.length) return []
  await tx.update(brews).set({ status: 'stopped', endedAt: at }).where(inArray(brews.id, rows.map(r => r.id)))
  return rows.map(r => ({ brewId: r.id, userId: r.userId }))
}
