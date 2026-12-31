// Настоящий Python-агент дочерним процессом (support/fake_agent.py: Controller и Link из agent/, пивоварня —
// FakeBrewery) — дымовые тесты совместимости протокола. Нужен venv агента (agent/.venv, как в agent/README.md):
// без него тесты пропускаются.
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const AGENT_DIR = fileURLToPath(new URL('../../../../agent', import.meta.url))
const SCRIPT = fileURLToPath(new URL('./fake_agent.py', import.meta.url))

/** Python из venv агента; HOPLAB_AGENT_PYTHON — свой путь. */
export const AGENT_PYTHON = process.env.HOPLAB_AGENT_PYTHON
  ?? join(AGENT_DIR, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')

export const hasPythonAgent = existsSync(AGENT_PYTHON)

/** Пивоварня в простое после подключения (IDLE в service/tests/test_brewery.py). */
export const IDLE = { 1: false, 104: 0, 101: 0, 10: 200, 109: '14', 144: 0 }

export interface StartOptions {
  /** Чем запускать (по умолчанию — Python из venv агента) и что (fake_agent.py): для тестов самой обвязки. */
  python?: string
  script?: string
  /** Сколько ждать {"ready": true}. */
  readyTimeoutMs?: number
  /** Файл памяти агента от прошлого запуска (state()): «перезапуск агента» с той же памятью; его каталог не удаляется. */
  state?: string
}

export class PythonAgent {
  private nextId = 1
  private waiting = new Map<number, { resolve: (msg: Record<string, unknown>) => void; reject: (e: Error) => void }>()
  readonly exited: Promise<number | null>
  readonly output: string[] = []

  private constructor(private readonly proc: ChildProcessWithoutNullStreams, private readonly dir: string | null,
    readonly stateFile: string) {
    this.exited = new Promise((resolve) => {
      proc.once('close', (code) => {
        // процесс вышел — ответов больше не будет
        for (const w of this.waiting.values()) w.reject(new Error(`агент вышел (${code}): ${this.output.join('')}`))
        this.waiting.clear()
        resolve(code)
      })
      proc.once('error', () => resolve(null))
    })
    proc.stderr.on('data', (d: Buffer) => this.output.push(d.toString()))
  }

  /** Запустить агента и дождаться, пока он поднимется (к сервису он подключается и переподключается сам). Не
   *  поднялся за срок или вышел — процесс убит, временный каталог удалён, ошибка. */
  static async start(url: string, token: string, options: StartOptions = {}): Promise<PythonAgent> {
    const dir = options.state ? null : mkdtempSync(join(tmpdir(), 'hoplab-agent-'))
    const stateFile = options.state ?? join(dir!, 'state.json')
    const proc = spawn(options.python ?? AGENT_PYTHON, [options.script ?? SCRIPT, url, token, stateFile], {
      env: { ...process.env, PYTHONPATH: AGENT_DIR, PYTHONUNBUFFERED: '1' },
    })
    const agent = new PythonAgent(proc, dir, stateFile)
    const lines = createInterface({ input: proc.stdout })
    let timer: NodeJS.Timeout | undefined
    const ready = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('агент не поднялся за срок')), options.readyTimeoutMs ?? 15_000)
      proc.once('error', reject)
      proc.once('close', code => reject(new Error(`агент вышел (${code}): ${agent.output.join('')}`)))
      lines.on('line', (line) => {
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line) as Record<string, unknown>
        } catch {
          agent.output.push(`${line}\n`)
          return
        }
        if (msg.ready) resolve()
        else agent.waiting.get(msg.id as number)?.resolve(msg)
      })
    })
    try {
      await ready
      return agent
    } catch (e) {
      await agent.stop()
      throw e
    } finally {
      clearTimeout(timer)
    }
  }

  request(op: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      if (this.proc.exitCode !== null || this.proc.signalCode !== null) {
        reject(new Error('агент уже вышел'))
        return
      }
      this.waiting.set(id, {
        resolve: (msg) => {
          this.waiting.delete(id)
          resolve(msg)
        },
        reject,
      })
      this.proc.stdin.write(`${JSON.stringify({ id, op, ...extra })}\n`)
    })
  }

  online() {
    return this.request('online')
  }

  push(dps: Record<string | number, unknown>) {
    return this.request('push', { dps })
  }

  async writes() {
    return (await this.request('writes')).writes as Record<string, unknown>[]
  }

  async buffer() {
    return (await this.request('buffer')).buffer as number
  }

  /** Остановить (если ещё жив) и удалить временный каталог; повторный вызов безвреден. keepState — память агента
   *  оставить для следующего запуска (start({ state })); каталог тогда удалит тот, кто его возьмёт, — remove(). */
  async stop(keepState = false) {
    if (this.proc.pid !== undefined && this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill('SIGKILL')
    if (this.proc.pid !== undefined) await this.exited
    if (!keepState) this.remove()
  }

  /** Удалить временный каталог памяти агента. */
  remove() {
    if (this.dir) rmSync(this.dir, { recursive: true, force: true })
  }
}
