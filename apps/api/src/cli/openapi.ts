// Выгрузка OpenAPI для типов интерфейса: pnpm --filter @hoplab/api openapi [путь] (по умолчанию apps/api/openapi.json);
// в образе — node dist/cli/openapi.mjs [путь]. Аналог `python -m app openapi`.
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildOpenApi, openApiText } from '../openapi'

const path = resolve(process.argv.slice(2).filter(a => a !== '--')[0] ?? new URL('../../openapi.json', import.meta.url).pathname)
writeFileSync(path, openApiText(await buildOpenApi()))
console.log(`OpenAPI записан: ${path}`)
