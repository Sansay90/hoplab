// Шаблон `pnpm new:module`: отказы по имени и самопроверка — раздел под временным именем генерируется в настоящий
// src/, на нём гоняются eslint и tsc, он подключается к приложению и отвечает; после — удаляется. Так шаблон не
// протухает, пока меняются правила границ, образец и зависимости.
import { execFile } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ESLint } from 'eslint'
import { afterAll, describe, expect, it } from 'vitest'
import { createModule, hint, ModuleNameError, moduleNames } from '../scripts/new-module-lib'
import { describeDb, useTestDb } from './db'
import { createClient, makeApp } from './helpers'

const root = fileURLToPath(new URL('..', import.meta.url))
const TEMP = 'zz-template-check'

function cleanup() {
  rmSync(`${root}src/${TEMP}`, { recursive: true, force: true })
  rmSync(`${root}test/${TEMP}.test.ts`, { force: true })
}

describe('new:module: имя раздела', () => {
  it('kebab-case и camelCase годятся, имена идентификаторов и адреса — из них', () => {
    expect(moduleNames('brew-day')).toEqual({ dir: 'brew-day', camel: 'brewDay', kebab: 'brew-day' })
    expect(moduleNames('brewDay')).toEqual({ dir: 'brewDay', camel: 'brewDay', kebab: 'brew-day' })
    expect(moduleNames('notes')).toEqual({ dir: 'notes', camel: 'notes', kebab: 'notes' })
  })

  it.each(['', 'Notes', '1notes', 'brew_day', 'brew day', 'brew--day', '-brew', 'brew-', 'BrewDay', 'пиво', '../x', 'a/b'])('«%s» — отказ', (name) => {
    expect(() => moduleNames(name)).toThrow(ModuleNameError)
  })

  it('имя занято — отказ, ничего не создаётся', () => {
    for (const name of ['equipment', 'auth', 'health', 'db', 'access']) {
      expect(() => createModule(name, root)).toThrow(/уже есть/)
    }
    expect(existsSync(`${root}src/equipment/routes.ts`)).toBe(true)
  })

  it('подсказка называет регистрацию в buildApp', () => {
    expect(hint(moduleNames('brew-day'))).toContain('app.register(brewDayRoutes, { prefix: \'/api\' })')
  })
})

describeDb('new:module: сгенерированный раздел', () => {
  const db = useTestDb()
  afterAll(cleanup)

  it('создаётся, проходит eslint и tsc, подключается и отвечает; повторное создание — отказ', async () => {
    cleanup()
    const { files } = createModule(TEMP, root)
    expect(files.map(f => f.slice(root.length))).toEqual([
      `src/${TEMP}/routes.ts`, `src/${TEMP}/service.ts`, `src/${TEMP}/queries.ts`, `src/${TEMP}/schemas.ts`, `src/${TEMP}/index.ts`,
      `test/${TEMP}.test.ts`,
    ])
    expect(() => createModule(TEMP, root)).toThrow(/уже есть/)

    // eslint: границы слоёв и стиль — без единого замечания
    const results = await new ESLint({ cwd: root }).lintFiles(files)
    const messages = results.flatMap(r => r.messages.map(m => `${r.filePath.slice(root.length)}:${m.line} ${m.ruleId} ${m.message}`))
    expect(messages).toEqual([])

    // tsc по всему пакету: сгенерированные файлы входят в src и test
    const tsc = createRequire(import.meta.url).resolve('typescript/lib/tsc.js')
    const run = promisify(execFile)
    const out = await run(process.execPath, [tsc, '--noEmit', '-p', root], { cwd: root }).then(() => '', (e: { stdout: string }) => e.stdout)
    expect(out).toBe('')

    // раздел подключается и отвечает
    const { zzTemplateCheckRoutes } = await import(/* @vite-ignore */ `${root}src/${TEMP}/index.ts`)
    const app = await makeApp({}, db())
    await app.register(zzTemplateCheckRoutes, { prefix: '/api' })
    expect((await createClient(app).get(`/${TEMP}/ping`)).status).toBe(401)
    const c = createClient(app)
    const me = (await c.signup('brewer@test.local')).body
    const res = await c.get(`/${TEMP}/ping`)
    expect([res.status, res.body.userId]).toEqual([200, me.id])
    const spec = (await app.inject('/openapi.json')).json()
    expect(spec.paths[`/api/${TEMP}/ping`].get.tags).toEqual([TEMP])
  }, 180_000)
})
