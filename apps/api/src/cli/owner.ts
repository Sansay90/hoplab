// Точка входа: pnpm --filter @hoplab/api owner почта (dev, через tsx); в образе — node dist/cli/owner.mjs почта
// (DATABASE_URL и ADMIN_EMAILS из окружения).
import { ConfigError, loadConfigFromProcess } from '../config'
import { runOwner } from './owner-command'

try {
  // pnpm 10 передаёт разделитель «--» дальше (pnpm … owner -- почта) — аргументам он не мешает
  const argv = process.argv.slice(2).filter(a => a !== '--')
  process.exitCode = await runOwner(argv, loadConfigFromProcess(), line => console.log(line))
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : e)
  process.exitCode = 1
}
