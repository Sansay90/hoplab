// `pnpm new:module <имя>` — каркас раздела API (шаблон и правила имени — scripts/new-module-lib.ts).
import { fileURLToPath } from 'node:url'
import { createModule, hint, ModuleNameError } from './new-module-lib'

const [name, ...rest] = process.argv.slice(2)
if (!name || rest.length) {
  console.error('Использование: pnpm new:module <имя> — kebab-case (brew-day) или camelCase (brewDay)')
  process.exit(2)
}
try {
  const { names, files } = createModule(name, fileURLToPath(new URL('..', import.meta.url)))
  console.log(`${files.map(f => `  + ${f}`).join('\n')}\n\n${hint(names)}`)
} catch (e) {
  if (!(e instanceof ModuleNameError)) throw e
  console.error(e.message)
  process.exit(1)
}
