// Шаблон раздела API: `pnpm new:module <имя>` создаёт src/<имя>/ (routes, service, queries, schemas, index) и
// test/<имя>.test.ts — минимальный каркас по образцу equipment: один маршрут-пример с requireUser, сервис
// (deps, viewer), запрос и схемы. Шаблон проверяет test/new-module.test.ts: в изолированной временной копии пакета
// генерирует раздел, гоняет на нём eslint, tsc и сам сгенерированный тест — шаблон не протухнет, пока правила и образец меняются.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'

export class ModuleNameError extends Error {}

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
const CAMEL = /^[a-z][a-z0-9]*([A-Z][a-z0-9]*)+$/

export interface ModuleNames {
  /** Как назван раздел: имя папки и файла теста. */
  dir: string
  /** camelCase: имя плагина (<camel>Routes) и тестов. */
  camel: string
  /** kebab-case: адрес маршрутов и тег OpenAPI. */
  kebab: string
}

/** Имя раздела — kebab-case (`brew-day`) или camelCase (`brewDay`), латиницей; иначе ModuleNameError. */
export function moduleNames(name: string): ModuleNames {
  if (!KEBAB.test(name) && !CAMEL.test(name)) {
    throw new ModuleNameError(`имя раздела «${name}» не годится: kebab-case (brew-day) или camelCase (brewDay), латиницей, с буквы`)
  }
  const camel = name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())
  const kebab = camel.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)
  return { dir: name, camel, kebab }
}

function files({ camel, kebab, dir }: ModuleNames) {
  const plugin = `${camel}Routes`
  return {
    routes: `// HTTP раздела ${dir}: схема запроса и ответа, кто спрашивает, вызов сервиса, код ответа.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { requireUser, viewerOf } from '../auth'
import { pingSchema } from './schemas'
import * as service from './service'

export const ${plugin}: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/${kebab}/ping', {
    onRequest: requireUser,
    schema: { tags: ['${kebab}'], summary: 'Пример: кто спрашивает', response: { 200: pingSchema } },
  }, request => service.ping(deps, viewerOf(request)))
}
`,
    service: `// Смысл раздела ${dir}: права (access.ts), правила, ошибки предметной области. Без HTTP и без SQL.
import type { Viewer } from '../auth'
import type { Deps } from '../deps'
import * as q from './queries'
import type { Ping } from './schemas'

/** Пример: функция сервиса — (deps, viewer, input); deps — только то, что нужно. */
export async function ping(deps: Pick<Deps, 'db'>, viewer: Viewer): Promise<Ping> {
  return { userId: viewer.id, at: await q.serverTime(deps.db) }
}
`,
    queries: `// SQL раздела ${dir}: функции (db, …), транзакции — здесь. Прав и HTTP здесь нет.
import { sql } from 'drizzle-orm'
import type { Db } from '../db/client'

/** Пример запроса: время сервера базы, unix-секунды (execute отдаёт значения текстом — число разбираем сами). */
export async function serverTime(db: Db) {
  const { rows } = await db.execute<{ at: string }>(sql\`select extract(epoch from now()) as at\`)
  return Number(rows[0]!.at)
}
`,
    schemas: `// Схемы API раздела ${dir}: тела и ответы → OpenAPI. Ключи JSON — camelCase, время — unix-секунды.
import { z } from 'zod'

export const pingSchema = z.object({
  userId: z.string(),
  at: z.number().describe('время сервера, unix-секунды'),
})

export type Ping = z.infer<typeof pingSchema>
`,
    index: `// Публичный вход раздела ${dir}: плагин маршрутов и то, что нужно другим разделам.
export { ${plugin} } from './routes'
`,
    test: `// Раздел ${dir}: пример теста через app.inject() на настоящем Postgres (TEST_DATABASE_URL).
import { describe, expect, it } from 'vitest'
import { describeDb, useTestDb } from './db'
import { createClient, makeApp } from './helpers'

const PING = '/api/${kebab}/ping'

/** Приложение — настоящее, из buildApp: раздел сам себя не подключает. Не зарегистрирован в src/app.ts — тест красный. */
async function appWithSection(...args: Parameters<typeof makeApp>) {
  const app = await makeApp(...args)
  if (!app.hasRoute({ method: 'GET', url: PING })) {
    throw new Error('раздел ${dir} не подключён к приложению: добавь в src/app.ts import { ${plugin} } from \\'./${dir}\\' и await app.register(${plugin}, { prefix: \\'/api\\' }) в buildApp')
  }
  return app
}

describe('${dir}: гость', () => {
  it('пример — 401', async () => {
    const app = await appWithSection()
    expect((await createClient(app).get('/${kebab}/ping')).status).toBe(401)
  })
})

describeDb('${dir}', () => {
  const db = useTestDb()

  it('пример: вошедший получает свой id', async () => {
    const app = await appWithSection({}, db())
    const c = createClient(app)
    const me = (await c.signup('brewer@test.local')).body
    const res = await c.get('/${kebab}/ping')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ userId: me.id })
    expect(typeof res.body.at).toBe('number')
    const spec = (await app.inject('/openapi.json')).json()
    expect(spec.paths[PING].get.tags).toEqual(['${kebab}'])
  })
})
`,
  }
}

/** Раздел с тем же адресом уже есть (`brew-day` и `brewDay` — один маршрут `/brew-day/ping`, `brew-2` и `brew2` — тоже)
 *  или то же имя занято — ModuleNameError. Смотрит src (папки и файлы корня) и test (*.test.ts). */
function assertFree(name: string, names: ModuleNames, root: string) {
  const places: [folder: string, strip: RegExp, onlyTests: boolean][] = [
    [join(root, 'src'), /\.ts$/, false], [join(root, 'test'), /\.test\.ts$/, true],
  ]
  for (const [folder, strip, onlyTests] of places) {
    if (!existsSync(folder)) continue
    for (const entry of readdirSync(folder)) {
      if (onlyTests && !strip.test(entry)) continue                            // в test свои не-разделы: helpers.ts, db.ts, fixtures
      const base = entry.replace(strip, '')
      let theirs: ModuleNames
      try {
        theirs = moduleNames(base)
      } catch (e) {
        if (e instanceof ModuleNameError) continue                           // не раздел: имя не из нашего формата
        throw e
      }
      if (theirs.kebab !== names.kebab) continue
      const path = join(folder, entry)
      throw new ModuleNameError(base === name
        ? `раздел «${name}» уже есть: ${path}`
        : `имя «${name}» даёт тот же адрес /${names.kebab}/…, что и существующее «${base}»: ${path}`)
    }
  }
}

const isExists = (e: unknown): e is NodeJS.ErrnoException => e instanceof Error && (e as NodeJS.ErrnoException).code === 'EEXIST'

/**
 * Записать файлы раздела — только новые: папка и каждый файл создаются эксклюзивно, существующее не перезаписывается
 * (две одновременные команды с одним именем не затрут друг друга). Сбой посередине — убирается только созданное этим
 * вызовом; занято — ModuleNameError.
 */
export function writeModule(names: ModuleNames, root: string) {
  const dir = join(root, 'src', names.dir)
  const testFile = join(root, 'test', `${names.dir}.test.ts`)
  const f = files(names)
  const created: string[] = []
  const write = (path: string, text: string) => {
    const fd = openSync(path, 'wx')
    created.push(path)
    try {
      writeSync(fd, text)
    } finally {
      closeSync(fd)
    }
    return path
  }
  try {
    mkdirSync(join(root, 'test'), { recursive: true })
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(dir)                                                           // занято — EEXIST, ничего не тронуто
    created.push(dir)
    const written = [
      ['routes.ts', f.routes], ['service.ts', f.service], ['queries.ts', f.queries], ['schemas.ts', f.schemas], ['index.ts', f.index],
    ].map(([file, text]) => write(join(dir, file!), text!))
    return [...written, write(testFile, f.test)]
  } catch (e) {
    for (const path of created.reverse()) rmSync(path, { recursive: true, force: true })
    if (isExists(e)) throw new ModuleNameError(`раздел «${names.dir}» уже есть: ${e.path}`)
    throw e
  }
}

/** Создать раздел в проекте root (папка apps/api); возвращает созданные файлы. Имя занято, совпадает по адресу с
 *  существующим или не годится — ModuleNameError. */
export function createModule(name: string, root: string) {
  const names = moduleNames(name)
  assertFree(name, names, root)
  return { names, files: writeModule(names, root) }
}

/** Что дописать руками после создания. */
export function hint({ camel, dir }: ModuleNames) {
  return `Раздел «${dir}» создан. Дальше руками:
  1. src/app.ts: import { ${camel}Routes } from './${dir}' и await app.register(${camel}Routes, { prefix: '/api' }) к остальным разделам
     (пока раздел не подключён, его тест красный с этой подсказкой — тесты идут через настоящий buildApp);
  2. таблицы раздела — в src/db/schema.ts, затем pnpm --filter @hoplab/api db:generate (миграция идёт в коммит);
  3. вместо примера ping — настоящие маршруты, сервис и запросы; права — только через src/access.ts;
  4. тесты по сценариям из docs/scenarios.md, строки раздела — в test/docs.test.ts;
  5. проверить: pnpm lint && pnpm typecheck && pnpm test && pnpm knip.
Образец — src/equipment/.`
}
