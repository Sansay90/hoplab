// Команда «агенты у пивоварен и их токены» (как `python -m app agents …` в service/app/cli.py): разбор аргументов
// и вызов раздела brewery — SQL здесь нет. Запуск — agents.ts (в dev: pnpm --filter @hoplab/api agents new "Название").
import { parseArgs } from 'node:util'
import { agentOwner, AgentOwnerError, agentsOf, createAgent } from '../brewery'
import type { Config } from '../config'
import { createDb, migrateDb } from '../db'

const USAGE = `Агенты у пивоварен и их токены (база — DATABASE_URL; миграции команда применяет сама).

  agents new [название] [--email почта]   новый агент — токен печатается один раз (по умолчанию «Агент»)
  agents list [--email почта]             агенты пользователя и когда были на связи

--email — чей агент; без неё — единственного пользователя.
`

const pad = (n: number) => String(n).padStart(2, '0')

/** 31.12.2026 14:05 — местное время, как strftime("%d.%m.%Y %H:%M") у Python. */
export function formatSeen(at: Date | null) {
  if (!at) return 'ещё не подключался'
  return `${pad(at.getDate())}.${pad(at.getMonth() + 1)}.${at.getFullYear()} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** Выполнить команду; вернуть код выхода (0 — успех). */
export async function runAgents(argv: string[], config: Config, out: (line: string) => void): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { email: { type: 'string' }, help: { type: 'boolean' } },
  })
  const [action, name, ...extra] = positionals
  if (values.help) {
    out(USAGE)
    return 0
  }
  if ((action !== 'new' && action !== 'list') || extra.length || (action === 'list' && name !== undefined)) {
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
    const owner = await agentOwner({ db }, values.email)
    if (action === 'new') {
      out(await createAgent({ db }, owner, name || 'Агент'))
      return 0
    }
    for (const a of await agentsOf({ db }, owner)) out(`${a.name} · ${formatSeen(a.lastSeenAt)}`)
    return 0
  } catch (e) {
    if (e instanceof AgentOwnerError) {
      out(e.message)
      return 1
    }
    throw e
  } finally {
    await db.$client.end()
  }
}
