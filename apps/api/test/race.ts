// Встреча запроса с чужой записью: строка рецепта заблокирована, запрос уходит и встаёт в очередь на замок, потом
// блокирующая сторона вносит изменение и фиксирует его. Без замка запрос завершился бы по устаревшей проверке прав.
import { eq } from 'drizzle-orm'
import { recipes } from '../src/db/schema'
import type { Db, Tx } from '../src/db'

export const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Есть ли в базе запрос, ждущий замка. */
async function someoneWaits(db: Db) {
  const { rows } = await db.$client.query('select 1 from pg_locks where not granted')
  return rows.length > 0
}

/**
 * Запрос встречается с чужой записью: строка рецепта заблокирована, запрос уходит и (если он берёт замок) встаёт в
 * очередь, а потом блокирующая сторона вносит изменение (change) и фиксирует его. Без замка запрос завершился бы по
 * устаревшей проверке прав — до change.
 */
export async function race<T>(db: Db, rid: string, change: (tx: Tx) => Promise<void>, send: () => Promise<T>): Promise<T> {
  let release = () => {}
  const mayGo = new Promise<void>((resolve) => { release = resolve })
  let ready = () => {}
  const locked = new Promise<void>((resolve) => { ready = resolve })
  const holder = db.transaction(async (tx) => {
    await tx.select({ id: recipes.id }).from(recipes).where(eq(recipes.id, rid)).for('update')
    ready()
    await mayGo
    await change(tx)
  })
  await locked
  const pending = send()
  const settled = pending.then(() => true, () => true)
  for (let i = 0; i < 100 && !(await someoneWaits(db)); i++) {
    if (await Promise.race([settled, delay(20).then(() => false)])) break
  }
  release()
  await holder
  return pending
}

export const makePrivate = (rid: string) => async (tx: Tx) => {
  await tx.update(recipes).set({ visibility: 'private' }).where(eq(recipes.id, rid))
}
export const dropRecipe = (rid: string) => async (tx: Tx) => {
  await tx.delete(recipes).where(eq(recipes.id, rid))
}
