// Контракт API для интерфейса: apps/web/openapi.json — ровно то, что строит API из своих схем. По этому файлу
// nuxt-open-fetch генерирует типы интерфейса, так что устаревший файл — это типы, которые врут.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildOpenApi, openApiText } from '../src/openapi'

const WEB_SPEC = new URL('../../web/openapi.json', import.meta.url)
const HINT = 'apps/web/openapi.json устарел — из apps/web: pnpm api:types (или pnpm --filter @hoplab/api openapi ../web/openapi.json)'

describe('контракт API', () => {
  it('apps/web/openapi.json совпадает со сгенерированным', async () => {
    const generated = openApiText(await buildOpenApi())
    // на Windows git может отдать файл с CRLF — сравниваем по смыслу строк
    expect(readFileSync(WEB_SPEC, 'utf8').replaceAll('\r\n', '\n') === generated, HINT).toBe(true)
  })

  it('вывод детерминирован: компоненты по алфавиту, два запуска — один текст', async () => {
    const spec = await buildOpenApi() as { components: { schemas: Record<string, unknown> } }
    const names = Object.keys(spec.components.schemas)
    expect(names).toEqual(names.toSorted())
    expect(openApiText(await buildOpenApi())).toBe(openApiText(spec))
  })
})
