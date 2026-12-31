// Транзакция с пределами для фоновых задач: чужой замок или зависший запрос не держат проход (а за ним — запросы,
// которые его ждут, и остановку сервиса) дольше пределов. Ошибка по пределу — обычное исключение: проход падает,
// следующий пойдёт по расписанию.
import { sql } from 'drizzle-orm'
import type { Db, Tx } from './client'

export interface Bounds {
  /** Сколько ждать чужой замок строки, мс (lock_timeout). */
  lockMs: number
  /** Сколько может идти один запрос, мс (statement_timeout). */
  statementMs: number
}

/** Пределы фоновых задач по умолчанию: замок — 3 с, запрос — 15 с. */
export const BACKGROUND: Bounds = { lockMs: 3000, statementMs: 15_000 }

const ms = (value: number) => Math.max(1, Math.round(value))

/** fn в транзакции с set local lock_timeout и statement_timeout (действуют до её конца). */
export function boundedTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>, bounds: Bounds = BACKGROUND): Promise<T> {
  return db.transaction(async (tx) => {
    // SET не принимает параметров — числа проверены, в SQL идут только они
    await tx.execute(sql.raw(`set local lock_timeout = ${ms(bounds.lockMs)}; set local statement_timeout = ${ms(bounds.statementMs)}`))
    return fn(tx)
  })
}
