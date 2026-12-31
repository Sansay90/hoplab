// Быстрый агент на TS для сквозных тестов хаба: говорит по протоколу (src/brewery/protocol.ts), как agent/link.py —
// записи нумерует в пределах запуска (session), держит неподтверждённые и после переподключения шлёт их снова. Плюс
// то, чего настоящий агент не делает, — для крайних случаев: «сырые» сообщения, свои номера, молчание вместо hello.
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { serviceMessageSchema } from '../../src/brewery/protocol'
import type { ServiceMessage } from '../../src/brewery/protocol'

export const LIMITS = {
  maxSteps: 9, maxAdditions: 9, minTemp: 20, maxTemp: 100, boilTemp: 100.1, minWatts: 100, maxWatts: 2500, wattsStep: 100,
}

/** Состояние пивоварни в простое — как Controller.snapshot у агента. */
function idleSnapshot(extra: Record<string, unknown> = {}) {
  return {
    online: true, brewId: null, power: false, running: false, status: 'idle', mode: 'manual', temp: 20, setpoint: null,
    manualMinutes: null, manualWatts: null, pump: false, flow: null, step: 0, stepTarget: null,
    timer: { minutes: null, remaining: null, counting: false, at: Date.now() / 1000 }, alert: null, error: 0,
    settings: { calibration: 0, boilCompensation: 0, unit: 'c', model: '14', maxWatts: 2500 },
    deviceRecipe: null, additions: [], additionsPending: [], energy: { wh: 0, watts: 0 }, ...extra,
  }
}

export function waitFor<T>(check: () => T | undefined | false | null, timeoutMs = 5000, what = 'условие'): Promise<T> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value: T | undefined | false | null
      try {
        value = check()
      } catch (e) {
        reject(e as Error)
        return
      }
      if (value) resolve(value)
      else if (Date.now() > deadline) reject(new Error(`не дождались: ${what}`))
      else setTimeout(tick, 20)
    }
    tick()
  })
}

/** Ждать асинхронную проверку (запрос в базу и т. п.). */
export async function eventually<T>(check: () => Promise<T | undefined | false | null>, timeoutMs = 5000, what = 'условие') {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`не дождались: ${what}`)
    await new Promise(r => setTimeout(r, 25))
  }
}

export interface Closed {
  code: number
  reason: string
}

type Record_ = Record<string, unknown> & { seq: number }

export interface AgentOptions {
  tuyaId?: string
  name?: string
  session?: string
}

export class TestAgent {
  session: string
  seq = 0
  /** Записи, которые сервис ещё не подтвердил (как Link._buffer). */
  buffer: Record_[] = []
  /** Все сообщения сервиса по порядку. */
  received: ServiceMessage[] = []
  acked = 0
  deviceId?: string
  socket?: WebSocket
  closed?: Promise<Closed>
  /** Ответ на команду; undefined — не отвечать (агент «завис»). */
  onCommand: (msg: Extract<ServiceMessage, { type: 'command' }>) => Record<string, unknown> | undefined = () => ({ ok: true })
  private waiters: (() => void)[] = []
  /** Сколько сообщений было до текущего соединения: welcome ищем после них. */
  private opened = 0

  constructor(readonly url: string, readonly token: string, readonly options: AgentOptions = {}) {
    this.session = options.session ?? randomUUID()
  }

  /** Новый запуск агента: номера с начала, неподтверждённое потеряно (как у настоящего — память в процессе). */
  restart() {
    this.session = randomUUID()
    this.seq = 0
    this.buffer = []
    this.acked = 0
  }

  /** Открыть соединение (без hello). */
  open(): Promise<WebSocket> {
    const socket = new WebSocket(this.url, { headers: { Authorization: `Bearer ${this.token}` } })
    this.socket = socket
    this.opened = this.received.length
    this.closed = new Promise(resolve => socket.on('close', (code, reason) => resolve({ code, reason: reason.toString() })))
    socket.on('message', (data) => {
      const msg = serviceMessageSchema.parse(JSON.parse(data.toString()))
      this.received.push(msg)
      if (msg.type === 'ack') {
        this.acked = Math.max(this.acked, msg.seq)
        this.buffer = this.buffer.filter(r => r.seq > msg.seq)
      } else if (msg.type === 'command') {
        const result = this.onCommand(msg)
        if (result) this.send({ type: 'result', id: msg.id, ...result })
      }
      for (const w of this.waiters.splice(0)) w()
    })
    return new Promise((resolve, reject) => {
      socket.once('open', () => resolve(socket))
      socket.once('error', reject)
    })
  }

  /** Подключиться и представиться: hello → welcome, затем — неподтверждённые записи заново (как Link._session). */
  async connect(hello: Record<string, unknown> = {}) {
    await this.open()
    const brews = [...new Set(this.buffer.map(r => (r.brewId ?? (String(r.type).startsWith('brew') ? r.id : null)) as string | null).filter(Boolean))]
    this.send({
      type: 'hello', agent: 'test', session: this.session,
      device: { tuyaId: this.options.tuyaId ?? 'fake-easybrew', name: this.options.name ?? 'Имитация' },
      model: '14', limits: LIMITS, brewId: null, brews, ...hello,
    })
    const welcome = await this.next('welcome', 5000, this.opened)
    this.deviceId = welcome.deviceId
    for (const r of this.buffer) this.send(r)
    return welcome
  }

  send(msg: object) {
    this.socket?.send(JSON.stringify(msg))
  }

  /** Запись с очередным номером: в буфер и, если есть связь, — сервису. */
  record(msg: Record<string, unknown>) {
    const r = { ...msg, seq: ++this.seq }
    this.buffer.push(r)
    if (this.socket?.readyState === WebSocket.OPEN) this.send(r)
    return r.seq
  }

  reading(temp: number, extra: Record<string, unknown> = {}) {
    return this.record({ type: 'reading', brewId: null, at: Date.now() / 1000, temp, target: null, step: null, status: 'idle', ...extra })
  }

  event(kind: string, text: string, extra: Record<string, unknown> = {}, brewId: string | null = null) {
    return this.record({ type: 'event', brewId, data: { kind, text, at: Date.now() / 1000, ...extra } })
  }

  state(extra: Record<string, unknown> = {}) {
    this.send({ type: 'state', data: idleSnapshot(extra) })
  }

  waitAck(seq: number, timeoutMs = 5000) {
    return waitFor(() => this.acked >= seq, timeoutMs, `ack ${seq} (пришёл ${this.acked})`)
  }

  /** Следующее сообщение вида type после уже полученных (или уже полученное, если since меньше). */
  async next<T extends ServiceMessage['type']>(type: T, timeoutMs = 5000, since = 0): Promise<Extract<ServiceMessage, { type: T }>> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = this.received.slice(since).find(m => m.type === type)
      if (found) return found as Extract<ServiceMessage, { type: T }>
      if (Date.now() > deadline) throw new Error(`не пришло ${type}`)
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve)
        setTimeout(resolve, 50)
      })
    }
  }

  async close() {
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED) return
    this.socket.close()
    await this.closed
  }

  terminate() {
    this.socket?.terminate()
  }
}

/** Код ответа на попытку подключения, если сервис отказал до upgrade; undefined — соединение открылось. */
export function rejection(url: string, token?: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: token === undefined ? {} : { Authorization: `Bearer ${token}` } })
    socket.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode)
      socket.terminate()
    })
    socket.on('open', () => {
      resolve(undefined)
      socket.close()
    })
    socket.on('error', (e) => {
      if (!/Unexpected server response/.test(e.message)) reject(e)
    })
  })
}
