// Типы интерфейса на OpenAPI нового API: pnpm --filter @hoplab/api check:web-types.
// Во временной копии apps/web (рядом, apps/.web-types; рабочее дерево apps/web не трогается) подставляется «гибрид»:
// apps/web/openapi.json от Python, где операции и схемы, которые есть у нового API, заменены сгенерированными им.
// Дальше `nuxt prepare` (nuxt-open-fetch строит типы по гибриду) и `nuxt typecheck`. Ошибка типов в коде интерфейса —
// расхождение контракта: чинится схемами API, а не интерфейсом. По мере появления партий и хаба гибрид сам
// становится чище и в конце совпадёт с openapi.json нового API целиком. Ключ --keep оставляет копию для разбора.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildOpenApi } from '../src/openapi'

type Json = Record<string, unknown>
const apps = fileURLToPath(new URL('../../', import.meta.url))
const web = `${apps}web`
const copy = `${apps}.web-types`

/** Python-документ, где пути и компоненты, известные новому API, взяты из него. */
export function hybrid(python: Json, ours: Json): Json {
  const paths = { ...(python.paths as Json) }
  for (const [path, item] of Object.entries(ours.paths as Json)) {
    paths[path] = { ...(paths[path] as Json | undefined), ...(item as Json) }
  }
  const components = python.components as { schemas: Json }
  return { ...python, paths, components: { ...components, schemas: { ...components.schemas, ...(ours.components as { schemas: Json }).schemas } } }
}

const ours = await buildOpenApi() as Json
const python = JSON.parse(readFileSync(`${web}/openapi.json`, 'utf8')) as Json
const merged = hybrid(python, ours)

rmSync(copy, { recursive: true, force: true })
mkdirSync(copy)
// копия без сборки Nuxt; node_modules — символические ссылки той же глубины, остаются рабочими
for (const name of readdirSync(web)) {
  if (['.nuxt', '.output', '.data'].includes(name)) continue
  cpSync(`${web}/${name}`, `${copy}/${name}`, { recursive: true, verbatimSymlinks: true })
}
writeFileSync(`${copy}/openapi.json`, `${JSON.stringify(merged, null, 2)}\n`)

try {
  const nuxt = `${copy}/node_modules/.bin/nuxt`
  const run = (command: string) => spawnSync(nuxt, [command], { cwd: copy, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
  const prepare = run('prepare')
  if (prepare.status !== 0) {
    process.stderr.write(prepare.stdout + prepare.stderr)
    throw new Error('nuxt prepare не прошёл')
  }
  const check = run('typecheck')
  const errors = (check.stdout + check.stderr).split('\n').filter(line => /error TS\d+/.test(line))
  for (const line of errors) console.log(line)
  console.log(`Ошибок типов интерфейса на гибриде: ${errors.length}`)
  process.exitCode = errors.length > 0 || check.status !== 0 ? 1 : 0
  if (check.status !== 0 && errors.length === 0) process.stderr.write(check.stdout + check.stderr)
} finally {
  // --keep — оставить копию (apps/.web-types) для разбора: .nuxt/cache/open-fetch — типы по гибриду
  if (!process.argv.includes('--keep')) rmSync(copy, { recursive: true, force: true })
}
