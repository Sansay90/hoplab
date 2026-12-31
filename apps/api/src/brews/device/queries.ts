// SQL партий с пивоварни: то, что журнал пивоварни (хаб, шаг 6) делает с партиями. Каждая функция принимает пул или
// транзакцию Drizzle: хаб пишет показания и события в той же транзакции, где узнаёт id партии. Прав и HTTP здесь нет.
import { and, desc, eq, notInArray } from 'drizzle-orm'
import { brews, equipment, recipes } from '../../db/schema'
import type { Db, Tx } from '../../db'

type Conn = Db | Tx
export type NewDeviceBrew = typeof brews.$inferInsert

export async function brewOwner(db: Conn, id: string) {
  const [row] = await db.select({ deviceId: brews.deviceId, userId: brews.userId }).from(brews).where(eq(brews.id, id))
  return row ?? null
}

export async function brewForUpdate(db: Conn, id: string) {
  const [row] = await db.select().from(brews).where(eq(brews.id, id)).for('update')
  return row ?? null
}

/** Оборудование, которым стала пивоварня device; нет — null. */
export async function equipmentOfDevice(db: Conn, device: string) {
  const [row] = await db.select().from(equipment).where(eq(equipment.deviceId, device)).limit(1)
  return row ?? null
}

/** Рецепт по id: чей, кому виден, документ; нет — null. */
export async function recipeById(db: Conn, id: string) {
  const [row] = await db.select({ id: recipes.id, userId: recipes.userId, visibility: recipes.visibility, doc: recipes.doc })
    .from(recipes).where(eq(recipes.id, id))
  return row ?? null
}

export async function insertBrew(db: Conn, values: NewDeviceBrew) {
  await db.insert(brews).values(values)
}

export async function updateBrew(db: Conn, id: string, values: Partial<NewDeviceBrew>) {
  await db.update(brews).set(values).where(eq(brews.id, id))
}

/** Идущая программа пивоварни device — последняя начатая; нет — null. */
export async function runningBrew(db: Conn, device: string) {
  const [row] = await db.select({ id: brews.id, userId: brews.userId }).from(brews)
    .where(and(eq(brews.deviceId, device), eq(brews.status, 'running'))).orderBy(desc(brews.startedAt), desc(brews.id)).limit(1)
  return row ?? null
}

/** Идущие программы пивоварни device, кроме keep, — прерваны в at. Вернуть закрытые. */
export async function stopBrews(db: Conn, device: string, keep: string[], at: Date) {
  return db.update(brews).set({ status: 'stopped', endedAt: at })
    .where(and(eq(brews.deviceId, device), eq(brews.status, 'running'), ...(keep.length ? [notInArray(brews.id, keep)] : [])))
    .returning({ brewId: brews.id, userId: brews.userId })
}
