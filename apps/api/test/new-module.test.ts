// Шаблон `pnpm new:module`: отказы по имени и самопроверка. Раздел генерируется не в настоящий src/, а в изолированную
// временную копию пакета (папка `.template-check-*` внутри apps/api — чтобы работали node_modules и конфиги): в ней
// гоняются eslint, tsc и сам сгенерированный тест. Настоящие src/ и test/ не трогаются вовсе, а удаляется только то,
// что создал сам тест (папку даёт mkdtemp — своя на каждый запуск, поэтому два запуска не мешают друг другу).
// Статические проверки (генерация, eslint, tsc) от базы не зависят; с TEST_DATABASE_URL сгенерированный тест
// проходит и свою часть с базой.
import { spawn } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createModule, hint, ModuleNameError, moduleNames, writeModule } from '../scripts/new-module-lib'
import { testDatabaseUrl } from './db'

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const TEMP = 'zz-template-check'

/** Папки, созданные этим файлом тестов, — только их он и удаляет. */
const made: string[] = []
function tempDir(parent: string, prefix: string) {
  const dir = mkdtempSync(join(parent, prefix))
  made.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

/** Запуск процесса: код выхода и вывод — без исключения на ненулевой код (его проверяет тест). */
function run(command: string, args: string[], cwd: string) {
  // вложенный vitest не должен считать себя воркером внешнего
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST')))
  return new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const child = spawn(command, args, { cwd, env })
    let out = ''
    child.stdout.on('data', (d: Buffer) => { out += d })
    child.stderr.on('data', (d: Buffer) => { out += d })
    child.on('error', reject)
    child.on('close', code => resolve({ code, out }))
  })
}

/** Пустая «проектная» папка для проверок имён: ни node_modules, ни конфигов не нужно. */
const bareRoot = () => tempDir(tmpdir(), 'new-module-')

describe('new:module: имя раздела', () => {
  it('kebab-case и camelCase годятся, имена идентификаторов и адреса — из них', () => {
    expect(moduleNames('brew-day')).toEqual({ dir: 'brew-day', camel: 'brewDay', kebab: 'brew-day' })
    expect(moduleNames('brewDay')).toEqual({ dir: 'brewDay', camel: 'brewDay', kebab: 'brew-day' })
    expect(moduleNames('notes')).toEqual({ dir: 'notes', camel: 'notes', kebab: 'notes' })
  })

  it.each(['', 'Notes', '1notes', 'brew_day', 'brew day', 'brew--day', '-brew', 'brew-', 'BrewDay', 'пиво', '../x', 'a/b'])('«%s» — отказ', (name) => {
    expect(() => moduleNames(name)).toThrow(ModuleNameError)
  })

  it('подсказка называет регистрацию в buildApp и красный тест', () => {
    const text = hint(moduleNames('brew-day'))
    expect(text).toContain('app.register(brewDayRoutes, { prefix: \'/api\' })')
    expect(text).toContain('тест красный')
  })

  it('имя занято — отказ: папка, файл в корне src, тест; ничего не меняется', () => {
    const dir = bareRoot()
    mkdirSync(join(dir, 'src/notes'), { recursive: true })
    mkdirSync(join(dir, 'test'))
    writeFileSync(join(dir, 'src/notes/mine.ts'), 'мой файл')
    writeFileSync(join(dir, 'src/access.ts'), 'права')
    writeFileSync(join(dir, 'test/tap.test.ts'), 'мой тест')
    for (const name of ['notes', 'access', 'tap']) expect(() => createModule(name, dir)).toThrow(/уже есть/)
    expect(readdirSync(join(dir, 'src')).sort()).toEqual(['access.ts', 'notes'])
    expect(readFileSync(join(dir, 'src/notes/mine.ts'), 'utf8')).toBe('мой файл')
    expect(readFileSync(join(dir, 'src/access.ts'), 'utf8')).toBe('права')
    expect(readFileSync(join(dir, 'test/tap.test.ts'), 'utf8')).toBe('мой тест')
  })

  it.each([['brew-day', 'brewDay'], ['brewDay', 'brew-day'], ['brew-2', 'brew2'], ['brew2', 'brew-2']])('«%s» и «%s» — один адрес: второй — отказ', (first, second) => {
    const dir = bareRoot()
    createModule(first, dir)
    expect(() => createModule(second, dir)).toThrow(/тот же адрес/)
    expect(existsSync(join(dir, 'src', second))).toBe(false)
    expect(existsSync(join(dir, 'test', `${second}.test.ts`))).toBe(false)
    expect(() => createModule(first, dir)).toThrow(/уже есть/)
  })

  it('writeModule не перезаписывает: занята папка — файлы там целы; занят тест — созданная папка убирается, чужой тест цел', () => {
    const dir = bareRoot()
    mkdirSync(join(dir, 'src/foo'), { recursive: true })
    writeFileSync(join(dir, 'src/foo/routes.ts'), 'мои маршруты')
    expect(() => writeModule(moduleNames('foo'), dir)).toThrow(/уже есть/)
    expect(readdirSync(join(dir, 'src/foo'))).toEqual(['routes.ts'])
    expect(readFileSync(join(dir, 'src/foo/routes.ts'), 'utf8')).toBe('мои маршруты')
    expect(existsSync(join(dir, 'test/foo.test.ts'))).toBe(false)

    rmSync(join(dir, 'src/foo'), { recursive: true })
    mkdirSync(join(dir, 'test'), { recursive: true })
    writeFileSync(join(dir, 'test/foo.test.ts'), 'мой тест')
    expect(() => writeModule(moduleNames('foo'), dir)).toThrow(/уже есть/)          // файлы раздела записаны, на тесте — отказ
    expect(existsSync(join(dir, 'src/foo'))).toBe(false)                             // своё убрано целиком
    expect(readFileSync(join(dir, 'test/foo.test.ts'), 'utf8')).toBe('мой тест')     // чужое не тронуто
  })
})

describe('new:module: шаблон в изолированной копии', () => {
  let box = ''
  let files: string[] = []
  const realSrc = readdirSync(`${root}src`).sort()
  const realTests = readdirSync(`${root}test`).sort()

  beforeAll(() => {
    box = tempDir(root, '.template-check-')
    cpSync(`${root}src`, join(box, 'src'), { recursive: true })
    mkdirSync(join(box, 'test'))
    for (const file of ['helpers.ts', 'db.ts']) copyFileSync(`${root}test/${file}`, join(box, 'test', file))
    writeFileSync(join(box, 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.json', include: ['src', 'test'] }))
    writeFileSync(join(box, 'eslint.config.mjs'), 'export { default } from \'../eslint.config.mjs\'\n')
    writeFileSync(join(box, 'vitest.config.ts'),
      'import { defineConfig } from \'vitest/config\'\nexport default defineConfig({ test: { include: [\'test/**/*.test.ts\'], fileParallelism: false } })\n')
    files = createModule(TEMP, box).files
  })

  const rel = (f: string) => f.slice(box.length + 1)

  it('создаётся ровно набор файлов; повторное создание — отказ, файлы не тронуты', () => {
    expect(files.map(rel)).toEqual([
      `src/${TEMP}/routes.ts`, `src/${TEMP}/service.ts`, `src/${TEMP}/queries.ts`, `src/${TEMP}/schemas.ts`, `src/${TEMP}/index.ts`,
      `test/${TEMP}.test.ts`,
    ])
    const before = files.map(f => readFileSync(f, 'utf8'))
    expect(() => createModule(TEMP, box)).toThrow(/уже есть/)
    expect(files.map(f => readFileSync(f, 'utf8'))).toEqual(before)
  })

  it('eslint: границы слоёв и стиль — без единого замечания', async () => {
    const results = await new ESLint({ cwd: box }).lintFiles(files)
    expect(results).toHaveLength(files.length)                                       // ни один файл не пропущен конфигом
    const messages = results.flatMap(r => r.messages.map(m => `${rel(r.filePath)}:${m.line} ${m.ruleId} ${m.message}`))
    expect(messages).toEqual([])
  }, 120_000)

  it('tsc: код выхода 0, и сгенерированные файлы в проверку входят', async () => {
    const tsc = require.resolve('typescript/lib/tsc.js')
    const { code, out } = await run(process.execPath, [tsc, '--noEmit', '--listFiles', '-p', box], box)
    expect({ code, errors: out.split('\n').filter(l => l.includes('error TS')) }).toEqual({ code: 0, errors: [] })
    for (const f of files) expect(out, rel(f)).toContain(f)
  }, 120_000)

  /** Прогон сгенерированного теста в копии: отчёт vitest (json) и код выхода. */
  async function runGenerated() {
    const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs')
    const report = join(box, 'report.json')
    rmSync(report, { force: true })
    const { code, out } = await run(process.execPath,
      [vitest, 'run', `test/${TEMP}.test.ts`, '--reporter=json', `--outputFile=${report}`], box)
    const summary = existsSync(report) ? JSON.parse(readFileSync(report, 'utf8')) as { numPassedTests: number; numFailedTests: number } : null
    return { code, out, summary }
  }

  it('раздел не подключён к buildApp — сгенерированный тест красный и подсказывает, что сделать', async () => {
    const { code, out, summary } = await runGenerated()
    expect(code).not.toBe(0)
    expect(summary?.numFailedTests).toBeGreaterThan(0)
    expect(out + readFileSync(join(box, 'report.json'), 'utf8')).toContain('добавь в src/app.ts')
  }, 120_000)

  it('раздел подключён к buildApp — сгенерированный тест выполняется и проходит', async () => {
    const appFile = join(box, 'src/app.ts')
    const app = readFileSync(appFile, 'utf8')
    const importLine = 'import { equipmentRoutes } from \'./equipment\'\n'
    const registerLine = '  await app.register(equipmentRoutes, { prefix: \'/api\' })\n'
    expect(app).toContain(importLine)
    expect(app).toContain(registerLine)
    writeFileSync(appFile, app
      .replace(importLine, `${importLine}import { zzTemplateCheckRoutes } from './${TEMP}'\n`)
      .replace(registerLine, `${registerLine}  await app.register(zzTemplateCheckRoutes, { prefix: '/api' })\n`))

    const { code, out, summary } = await runGenerated()
    expect({ code, failed: summary?.numFailedTests, out: code === 0 ? '' : out }).toEqual({ code: 0, failed: 0, out: '' })
    // гость без базы всегда; с TEST_DATABASE_URL — и тест с базой (иначе он пропущен, а не прошёл)
    expect(summary?.numPassedTests).toBe(testDatabaseUrl() ? 2 : 1)
  }, 120_000)

  it('настоящие src/ и test/ не тронуты', () => {
    expect(readdirSync(`${root}src`).sort()).toEqual(realSrc)
    expect(readdirSync(`${root}test`).sort()).toEqual(realTests)
    expect(existsSync(`${root}src/${TEMP}`)).toBe(false)
  })
})
