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

export class PythonAgent {
  private nextId = 1
  private waiting = new Map<number, (msg: Record<string, unknown>) => void>()
  private readonly dir: string
  readonly exited: Promise<number | null>
  readonly output: string[] = []

  private constructor(private readonly proc: ChildProcessWithoutNullStreams, dir: string) {
    this.dir = dir
    this.exited = new Promise(resolve => proc.on('exit', code => resolve(code)))
    proc.stderr.on('data', (d: Buffer) => this.output.push(d.toString()))
  }

  /** Запустить агента и дождаться, пока он поднимется (к сервису он подключается сам и переподключается сам). */
  static async start(url: string, token: string): Promise<PythonAgent> {
    const dir = mkdtempSync(join(tmpdir(), 'hoplab-agent-'))
    const proc = spawn(AGENT_PYTHON, [SCRIPT, url, token, join(dir, 'state.json')], {
      env: { ...process.env, PYTHONPATH: AGENT_DIR, PYTHONUNBUFFERED: '1' },
    })
    const agent = new PythonAgent(proc, dir)
    const lines = createInterface({ input: proc.stdout })
    const ready = new Promise<void>((resolve, reject) => {
      proc.once('error', reject)
      proc.once('exit', code => reject(new Error(`агент вышел (${code}): ${agent.output.join('')}`)))
      lines.on('line', (line) => {
        const msg = JSON.parse(line) as Record<string, unknown>
        if (msg.ready) resolve()
        else agent.waiting.get(msg.id as number)?.(msg)
      })
    })
    await ready
    return agent
  }

  request(op: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.waiting.set(id, (msg) => {
        this.waiting.delete(id)
        resolve(msg)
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

  async stop() {
    if (this.proc.exitCode === null) this.proc.kill('SIGKILL')
    await this.exited
    rmSync(this.dir, { recursive: true, force: true })
  }
}
