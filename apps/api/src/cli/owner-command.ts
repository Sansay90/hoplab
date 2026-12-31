// Команда «отдать данные до входа владельцу»: учётке без почты (базы старых установок «у себя на ПК», где данные
// заводились до появления входа) назначается почта владельца. Разбор аргументов и вызов раздела auth — SQL здесь нет.
// Запуск — owner.ts (в dev: pnpm --filter @hoplab/api owner почта@пример.рф).
import { parseArgs } from 'node:util'
import { assignOwner, OwnerError } from '../auth'
import type { Config } from '../config'
import { createDb, migrateDb } from '../db'

const USAGE = `Отдать данные, заведённые до входа, их владельцу (база — DATABASE_URL; миграции команда применяет сама).

  owner почта   единственной учётке без почты — эта почта (не подтверждена, пароля нет);
                роль администратора — если адрес в ADMIN_EMAILS или список пуст

Дальше владелец на сайте: «Забыли пароль» → ссылка на почту (без SMTP — в журнале сервиса) → новый пароль.
`

/** Выполнить команду; вернуть код выхода (0 — успех). */
export async function runOwner(argv: string[], config: Config, out: (line: string) => void): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { help: { type: 'boolean' } } })
  if (values.help) {
    out(USAGE)
    return 0
  }
  const [email, ...extra] = positionals
  if (!email || extra.length) {
    out(USAGE)
    return 1
  }
  if (!config.databaseUrl) {
    out('не задан DATABASE_URL (переменная окружения или файл .env)')
    return 1
  }

  const db = createDb(config.databaseUrl)
  try {
    await migrateDb(db)
    await assignOwner({ db, config }, email)
    out(`данные до входа — у ${email.trim().toLowerCase()}: пусть задаст пароль через «Забыли пароль» на сайте`)
    return 0
  } catch (e) {
    if (e instanceof OwnerError) {
      out(e.message)
      return 1
    }
    throw e
  } finally {
    await db.$client.end()
  }
}
