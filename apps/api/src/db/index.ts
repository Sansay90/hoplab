// Публичный вход базы: подключение и миграции. Таблицы — schema.ts, запросы разделов — в их queries.ts.
import type { users } from './schema'

export { createDb } from './client'
export type { Db, DbOrTx, Tx } from './client'
export { migrateDb } from './migrate'

/** Строка таблицы users. */
export type User = typeof users.$inferSelect
