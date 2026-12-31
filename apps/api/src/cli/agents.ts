// Точка входа: pnpm --filter @hoplab/api agents new|list [название] [--email почта] (dev, через tsx);
// в образе — node dist/cli/agents.mjs new|list … (DATABASE_URL из окружения).
import { ConfigError, loadConfigFromProcess } from '../config'
import { runAgents } from './agents-command'

try {
  // pnpm 10 передаёт разделитель «--» дальше (pnpm … agents -- new) — аргументам он не мешает
  const argv = process.argv.slice(2).filter(a => a !== '--')
  process.exitCode = await runAgents(argv, loadConfigFromProcess(), line => console.log(line))
} catch (e) {
  console.error(e instanceof ConfigError ? e.message : e)
  process.exitCode = 1
}
