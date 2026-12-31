// Хаб агентов: соединения по WebSocket /api/agent, последнее состояние пивоварен, запись их журнала, команды.
// Спецификация — service/app/brewery/hub.py; протокол — protocol.ts и agent/README.md.
//
// Соединение открывает агент (токен проверяет routes.ts ещё до upgrade). Первым он шлёт hello (ждём helloTimeoutMs),
// сервис отвечает welcome. Записи агента (всё с seq) пишутся в базу, и только после commit уходит ack — в отличие от
// Python, где ack уходил после постановки в очередь (план node-migration.md, раздел 5). Инвариант порядка: агент по
// ack(seq) выбрасывает всё ≤ seq, поэтому записи одной пивоварни пишутся строго по порядку приёма — одной цепочкой
// (DeviceStream.chain), и ack(seq) уходит, только когда в базе всё ≤ seq. Показания копятся пачкой и пишутся одним
// insert раз в readingFlushMs; перед любой другой записью (и перед ack повтора) пачка сбрасывается в цепочку.
// Повтор (seq ≤ уже принятого в этом запуске агента) не пишется второй раз — подтверждается, когда в базе всё до
// него. Запуск агента (hello.session) сменился — номера с начала. Запись не удалась из-за базы — ack не уходит,
// соединение закрывается (1011), принятое, но не записанное агент пришлёт снова; сломанное сообщение (не по схеме,
// ошибка данных) подтверждается, иначе агент повторял бы его вечно (как в Python).
//
// Команды не копятся: агента нет на связи — Offline (503), связь оборвалась, пока команда ждала ответа, — Lost.
// Остановка (close): приём записей прекращается, очередь дописывается и подтверждается, соединения закрываются
// кодом 1001.
import type { RawData, WebSocket } from 'ws'
import type { Tx } from '../db'
import type { Deps } from '../deps'
import { AppError, Lost, Offline } from '../errors'
import { touchAgent } from './agents'
import { attachDevice, updateDevice } from './devices'
import { fromUnix, NO_BREWS } from './journal'
import type { BrewChange, BrewJournal, DeviceRef } from './journal'
import {
  brewFinishedSchema, brewStartedSchema, brewUpdatedSchema, deviceSchema, envelopeSchema, eventSchema, helloSchema,
  readingSchema, resultSchema, snapshotSchema,
} from './protocol'
import type {
  BrewEvent, CommandArgs, CommandName, CommandResult, EventMessage, Hello, ReadingMessage, Snapshot,
} from './protocol'
import { inTransaction, insertEvent, insertReadings } from './queries'
import type { AgentRow, ReadingRow } from './queries'

const HELLO_TIMEOUT_MS = 10_000
const READING_FLUSH_MS = 1000
// две ступени остановки (дописать очередь, дождаться закрытия соединений) укладываются в 10 с close-with-grace (main.ts)
const CLOSE_TIMEOUT_MS = 3000

/** Коды закрытия WebSocket. */
const NORMAL = 1000
const GOING_AWAY = 1001
const POLICY = 1008
const INTERNAL = 1011

type LogFn = (obj: object | string, msg?: string) => void
/** Журнал соединения (request.log у Fastify, pino). */
interface HubLog {
  info: LogFn
  warn: LogFn
  error: LogFn
}

/** Что хаб рассказывает подписчикам: состояние, событие (brewing — событие идущей варки), партия изменилась. */
export type HubMessage
  = | { type: 'state'; data: Snapshot }
    | { type: 'event'; data: BrewEvent; brewing: boolean }
    | { type: 'brew'; userId: string; data: { id: string } }

type HubListener = (deviceId: string, msg: HubMessage) => void

export interface HubOptions extends Pick<Deps, 'db'> {
  /** Шов к разделу партий (journal.ts); по умолчанию партий нет. */
  brews?: BrewJournal
  /** Сколько ждать hello после подключения. */
  helloTimeoutMs?: number
  /** Как часто писать пачку показаний. */
  readingFlushMs?: number
  /** Сколько при остановке ждать дописывания очереди и закрытия соединений. */
  closeTimeoutMs?: number
}

export interface Hub {
  /** Обслужить подключённого агента (токен уже проверен) до конца соединения. */
  serve(socket: WebSocket, agent: AgentRow, log: HubLog): Promise<void>
  /** Подписаться на сообщения пивоварен; вернуть отписку. Ошибка подписчика не мешает остальным. */
  subscribe(fn: HubListener): () => void
  /** Чья пивоварня — id пользователя; undefined, если её агент не подключался с запуска сервиса. */
  owner(deviceId: string): string | undefined
  /** Последнее состояние пивоварни; без агента на связи — online: false; без пивоварни — «не в сети». */
  snapshot(deviceId: string | null | undefined): Snapshot
  /** Агент пивоварни на связи. */
  online(deviceId: string): boolean
  /** Команда пивоварне через агента → ответ агента { ok, status?, error? }. Offline — агента нет на связи, Lost — связь
   *  оборвалась до ответа. Сколько ждать, решает вызывающий: signal (control.ts — AbortSignal.timeout). */
  command<N extends CommandName>(
    deviceId: string | null | undefined, name: N, args: CommandArgs<N>, signal?: AbortSignal,
  ): Promise<CommandResult>
  /** Идёт остановка: новых агентов не принимаем. */
  readonly closing: boolean
  /** Остановка: приём записей прекращается, очередь дописывается, соединения закрываются кодом 1001. */
  close(): Promise<void>
}

/** Пивоварня ещё не подключалась — все поля явно, как в снимке агента. */
function offlineSnapshot(): Snapshot {
  return {
    online: false, brewId: null, power: false, running: false, status: null, mode: null, temp: null, setpoint: null,
    manualMinutes: null, manualWatts: null, pump: false, flow: null, step: 0, stepTarget: null,
    timer: { minutes: null, remaining: null, counting: false, at: 0 }, alert: null, error: 0,
    settings: { calibration: null, boilCompensation: null, unit: null, model: null, maxWatts: null },
    deviceRecipe: null, additions: [], additionsPending: [], energy: { wh: 0, watts: 0 },
  }
}

/** Запуск агента и что из его записей принято и записано. epoch растёт при сбое записи: всё, что стояло в очереди
 *  до сбоя, пропускается — агент пришлёт это снова (received откатывается к committed). */
interface Session {
  id: string | null
  received: number
  committed: number
  epoch: number
}

interface PendingCommand {
  resolve: (result: CommandResult) => void
  reject: (error: Error) => void
}

interface Link {
  socket: WebSocket
  agent: AgentRow
  device: DeviceRef
  session: Session
  log: HubLog
  /** Принимать ли записи: false — соединение сменилось, сервис останавливается или запись сломалась. */
  accepting: boolean
  commands: Map<number, PendingCommand>
  nextCommand: number
}

/** Пачка показаний одной сессии агента, ещё не поставленная в цепочку. */
interface Batch {
  session: Session
  epoch: number
  log: HubLog
  readings: ReadingMessage[]
  seq: number
  timer: NodeJS.Timeout
}

/** Журнал записи одной пивоварни: цепочка записей по порядку и текущая сессия агента. */
interface DeviceStream {
  device: DeviceRef
  session: Session
  chain: Promise<void>
  batch: Batch | null
}

interface Item {
  session: Session
  epoch: number
  log: HubLog
  /** Номер записи для ack; null — служебная запись (закрытие варок при hello). */
  seq: number | null
  /** Запись в базу (своя транзакция); вернуть то, что сделать после commit (разослать подписчикам). */
  write?: () => Promise<(() => void) | void>
}

const isString = (v: unknown): v is string => typeof v === 'string'

/** Ошибка в самом сообщении, а не в базе: повтор не поможет — подтвердить и забыть. Ошибки Postgres классов 22
 *  (данные) и 23 (ограничения) — тоже про данные; остальное (нет связи с базой, таймаут) — временное. */
function isPermanent(error: unknown): boolean {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (e instanceof AppError || e.name === 'ZodError') return true
    const code = (e as { code?: unknown }).code
    if (typeof code === 'string' && /^2[23]/.test(code)) return true
  }
  return false
}

function textOf(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data as ArrayBuffer).toString('utf8')
}

function parseJson(data: RawData): unknown {
  try {
    return JSON.parse(textOf(data))
  } catch {
    return undefined
  }
}

const issues = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
  error.issues.slice(0, 3).map(i => `${i.path.join('.') || '—'}: ${i.message}`).join('; ')

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref())

export function createHub(options: HubOptions): Hub {
  const { db } = options
  const brews = options.brews ?? NO_BREWS
  const helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS
  const readingFlushMs = options.readingFlushMs ?? READING_FLUSH_MS
  const closeTimeoutMs = options.closeTimeoutMs ?? CLOSE_TIMEOUT_MS

  const links = new Map<string, Link>()            // id пивоварни → соединение её агента
  const snapshots = new Map<string, Snapshot>()    // id пивоварни → последнее состояние от агента
  const owners = new Map<string, string>()         // id пивоварни → id пользователя (по агенту)
  const streams = new Map<string, DeviceStream>()  // id пивоварни → журнал записи
  const listeners = new Set<HubListener>()
  const sockets = new Set<WebSocket>()             // все открытые соединения, и те, что ещё без hello
  const serving = new Set<Promise<void>>()
  const state = { closing: false }

  function emit(deviceId: string, msg: HubMessage, log?: HubLog) {
    for (const fn of listeners) {
      try {
        fn(deviceId, msg)
      } catch (e) {
        log?.error({ err: e }, 'ошибка в подписчике хаба')
      }
    }
  }

  function emitBrews(deviceId: string, changes: BrewChange[], log: HubLog) {
    for (const c of changes) emit(deviceId, { type: 'brew', userId: c.userId, data: { id: c.brewId } }, log)
  }

  function send(socket: WebSocket, msg: object) {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
  }

  function snapshot(deviceId: string | null | undefined): Snapshot {
    const snap = deviceId ? snapshots.get(deviceId) : undefined
    if (!deviceId || !snap) return offlineSnapshot()
    return links.has(deviceId) ? snap : { ...snap, online: false }
  }

  // ── журнал записи ───────────────────────────────────────────────────────────

  /** Подтвердить запись — текущему соединению той же сессии агента (номера — в её пределах). */
  function ack(deviceId: string, session: Session, seq: number) {
    const link = links.get(deviceId)
    if (link && link.session === session) send(link.socket, { type: 'ack', seq })
  }

  function enqueue(stream: DeviceStream, item: Item) {
    // цепочка не должна оборваться: следующая запись ждёт предыдущую, даже если та сломалась непредвиденно
    stream.chain = stream.chain.then(() => run(stream, item)).catch((e: unknown) => {
      item.log.error({ err: e }, 'запись от агента сломалась')
    })
  }

  async function run(stream: DeviceStream, item: Item) {
    const { session } = item
    if (item.epoch !== session.epoch) return        // стояло в очереди до сбоя записи — агент пришлёт заново
    let after: (() => void) | undefined
    try {
      after = (await item.write?.()) ?? undefined
    } catch (e) {
      if (!isPermanent(e)) {
        broken(stream, item, e)
        return
      }
      item.log.warn({ err: e }, `запись от агента не принята (seq ${item.seq ?? '—'}): ${(e as Error).message}`)
    }
    if (item.seq !== null) {
      session.committed = Math.max(session.committed, item.seq)
      ack(stream.device.id, session, item.seq)
    }
    after?.()
  }

  /** Запись не удалась из-за базы: не подтверждать ни её, ни то, что за ней, — соединение закрыть, агент пришлёт снова. */
  function broken(stream: DeviceStream, item: Item, error: unknown) {
    const { session } = item
    item.log.error({ err: error }, 'запись в базу не удалась — соединение закрыто, агент пришлёт записи снова')
    session.epoch += 1
    session.received = session.committed
    if (stream.batch?.session === session) {
      clearTimeout(stream.batch.timer)
      stream.batch = null
    }
    const link = links.get(stream.device.id)
    if (link && link.session === session) {
      link.accepting = false
      link.socket.close(INTERNAL, 'запись в базу не удалась')
    }
  }

  /** Пачку показаний — в цепочку: по таймеру, перед любой другой записью, при смене сессии и остановке. */
  function flushBatch(stream: DeviceStream) {
    const batch = stream.batch
    if (!batch) return
    clearTimeout(batch.timer)
    stream.batch = null
    enqueue(stream, {
      session: batch.session, epoch: batch.epoch, log: batch.log, seq: batch.seq,
      write: () => writeReadings(stream.device, batch.readings),
    })
  }

  function addReading(stream: DeviceStream, link: Link, msg: ReadingMessage) {
    const { session } = link
    if (stream.batch && (stream.batch.session !== session || stream.batch.epoch !== session.epoch)) flushBatch(stream)
    if (!stream.batch) {
      stream.batch = {
        session, epoch: session.epoch, log: link.log, readings: [], seq: msg.seq,
        timer: setTimeout(() => flushBatch(stream), readingFlushMs),
      }
    }
    stream.batch.readings.push(msg)
    stream.batch.seq = msg.seq
  }

  /** Запись в цепочку после сброса пачки показаний. */
  function record(stream: DeviceStream, link: Link, seq: number | null, write?: Item['write']) {
    flushBatch(stream)
    enqueue(stream, { session: link.session, epoch: link.session.epoch, log: link.log, seq, write })
  }

  async function writeReadings(device: DeviceRef, rows: ReadingMessage[]) {
    await inTransaction(db, async (tx) => {
      const brewIds = new Map<string, string | null>()
      for (const id of new Set(rows.map(r => r.brewId).filter(isString))) brewIds.set(id, await brews.brewOf(tx, device, id))
      await insertReadings(tx, rows.map((r): ReadingRow => ({
        deviceId: device.id, brewId: r.brewId ? brewIds.get(r.brewId) ?? null : null, at: fromUnix(r.at), temp: r.temp,
        target: r.target ?? null, step: r.step ?? null, status: r.status ?? null,
      })))
    })
  }

  async function writeEvent(device: DeviceRef, msg: EventMessage, log: HubLog) {
    const { kind, text, at, ...rest } = msg.data
    const extra = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined))
    const changes = await inTransaction(db, async (tx) => {
      const brewId = msg.brewId ? await brews.brewOf(tx, device, msg.brewId) : null
      await insertEvent(tx, {
        deviceId: device.id, brewId, at: fromUnix(at), kind, text, data: Object.keys(extra).length ? extra : null,
      })
      return { brewId, list: brewId ? await brews.eventWritten(tx, device, brewId, msg.data) : [] }
    })
    return () => {
      emit(device.id, { type: 'event', data: msg.data, brewing: changes.brewId !== null }, log)
      emitBrews(device.id, changes.list, log)
    }
  }

  function brewWrite(device: DeviceRef, log: HubLog, fn: (tx: Tx) => Promise<BrewChange[]>) {
    return async () => {
      const changes = await inTransaction(db, fn)
      return () => emitBrews(device.id, changes, log)
    }
  }

  // ── сообщения соединения ────────────────────────────────────────────────────

  function handle(link: Link, stream: DeviceStream, data: RawData) {
    if (!link.accepting) return
    const raw = parseJson(data)
    const envelope = envelopeSchema.safeParse(raw)
    if (!envelope.success) {
      link.log.warn(`агент «${link.agent.name}»: сообщение не разобрано`)
      return
    }
    const { type, seq } = envelope.data
    if (type === 'state') {
      const parsed = snapshotSchema.safeParse((raw as { data?: unknown }).data)
      if (!parsed.success) {
        link.log.warn(`агент «${link.agent.name}»: состояние не по схеме — ${issues(parsed.error)}`)
        return
      }
      snapshots.set(link.device.id, parsed.data)
      emit(link.device.id, { type: 'state', data: parsed.data }, link.log)
      return
    }
    if (type === 'result') {
      const parsed = resultSchema.safeParse(raw)
      const pending = parsed.success && typeof parsed.data.id === 'number' ? link.commands.get(parsed.data.id) : undefined
      if (parsed.success && pending) pending.resolve(parsed.data)
      return
    }
    if (seq === undefined) {
      link.log.warn(`агент «${link.agent.name}»: неизвестное сообщение ${type}`)
      return
    }
    const { session } = link
    if (seq <= session.received) {                // уже принято — повтор после переподключения
      record(stream, link, seq)
      return
    }
    session.received = seq                         // до записи: повтор по новому соединению не пройдёт
    const device = link.device
    const log = link.log
    const invalid = (error: { issues: { path: PropertyKey[]; message: string }[] }) => {
      log.warn(`агент «${link.agent.name}»: ${type} (seq ${seq}) не по схеме — ${issues(error)}`)
      record(stream, link, seq)                     // и сломанное подтверждаем — иначе вечный повтор
    }
    switch (type) {
      case 'reading': {
        const msg = readingSchema.safeParse(raw)
        if (msg.success) addReading(stream, link, msg.data)
        else invalid(msg.error)
        return
      }
      case 'event': {
        const msg = eventSchema.safeParse(raw)
        if (msg.success) record(stream, link, seq, () => writeEvent(device, msg.data, log))
        else invalid(msg.error)
        return
      }
      case 'brewStarted': {
        const msg = brewStartedSchema.safeParse(raw)
        if (msg.success) record(stream, link, seq, brewWrite(device, log, tx => brews.started(tx, device, msg.data)))
        else invalid(msg.error)
        return
      }
      case 'brewUpdated': {
        const msg = brewUpdatedSchema.safeParse(raw)
        if (msg.success) record(stream, link, seq, brewWrite(device, log, tx => brews.updated(tx, device, msg.data)))
        else invalid(msg.error)
        return
      }
      case 'brewFinished': {
        const msg = brewFinishedSchema.safeParse(raw)
        if (msg.success) record(stream, link, seq, brewWrite(device, log, tx => brews.finished(tx, device, msg.data)))
        else invalid(msg.error)
        return
      }
      case 'device': {
        const msg = deviceSchema.safeParse(raw)
        if (msg.success) {
          record(stream, link, seq, () => updateDevice({ db }, device.id, { model: msg.data.model, limits: msg.data.limits }))
        } else {
          invalid(msg.error)
        }
        return
      }
      default:
        log.warn(`агент «${link.agent.name}»: неизвестная запись ${type}`)
        record(stream, link, seq)
    }
  }

  /** Первое сообщение: hello — или undefined, если соединение закрылось или агент молчал helloTimeoutMs. */
  function firstMessage(socket: WebSocket, early: RawData[]): Promise<RawData | undefined> {
    return new Promise((resolve) => {
      const done = (data?: RawData) => {
        clearTimeout(timer)
        socket.off('message', onMessage)
        socket.off('close', onClose)
        resolve(data)
      }
      const onMessage = () => done(early.shift())
      const onClose = () => done()
      const timer = setTimeout(() => done(), helloTimeoutMs)
      socket.on('message', onMessage)
      socket.on('close', onClose)
    })
  }

  function streamOf(device: DeviceRef, sessionId: string | null): DeviceStream {
    let stream = streams.get(device.id)
    if (!stream) {
      stream = { device, session: newSession(sessionId), chain: Promise.resolve(), batch: null }
      streams.set(device.id, stream)
    } else if (stream.session.id !== sessionId) {  // агент перезапущен — номера с начала
      flushBatch(stream)
      stream.session = newSession(sessionId)
    }
    stream.device = device
    return stream
  }

  const newSession = (id: string | null): Session => ({ id, received: 0, committed: 0, epoch: 0 })

  async function attach(socket: WebSocket, agent: AgentRow, log: HubLog, hello: Hello) {
    try {
      return await attachDevice({ db }, agent, hello)
    } catch (e) {
      if (e instanceof AppError) {
        log.warn(`агент «${agent.name}» не представился: ${e.message}`)
        socket.close(POLICY, 'чужая пивоварня')     // причина закрытия — не длиннее 123 байт
      } else {
        log.error({ err: e }, `агент «${agent.name}»: пивоварня не записалась`)
        socket.close(INTERNAL, 'ошибка сервиса')
      }
      return undefined
    }
  }

  async function touch(agent: AgentRow, log: HubLog) {
    try {
      await touchAgent({ db }, agent.id)
    } catch (e) {
      log.error({ err: e }, `агент «${agent.name}»: время связи не записалось`)
    }
  }

  async function session(socket: WebSocket, agent: AgentRow, log: HubLog) {
    const early: RawData[] = []
    let onMessage = (data: RawData) => {
      early.push(data)
    }
    socket.on('message', data => onMessage(data))
    const closed = new Promise<void>(resolve => socket.once('close', () => resolve()))

    const first = await firstMessage(socket, early)
    const hello = first === undefined ? undefined : helloSchema.safeParse(parseJson(first))
    if (!hello?.success) {
      const why = first === undefined ? 'нет hello' : `ждали hello — ${issues(hello?.error ?? { issues: [] })}`
      log.warn(`агент «${agent.name}» не представился: ${why}`)
      socket.close(POLICY, 'ждали hello')
      return
    }
    const deviceId = await attach(socket, agent, log, hello.data)
    if (!deviceId) return
    if (socket.readyState !== socket.OPEN) return
    if (state.closing) {
      socket.close(GOING_AWAY, 'сервис останавливается')
      return
    }

    const device: DeviceRef = { id: deviceId, userId: agent.userId, agentId: agent.id }
    owners.set(deviceId, agent.userId)
    const stream = streamOf(device, hello.data.session ?? null)
    const link: Link = {
      socket, agent, device, session: stream.session, log, accepting: true, commands: new Map(), nextCommand: 1,
    }
    const old = links.get(deviceId)
    links.set(deviceId, link)
    if (old) {                                     // тот же агент переподключился — старое соединение лишнее
      old.accepting = false
      old.socket.close(NORMAL, 'агент подключился заново')
    }
    // варки, которые агент ещё ведёт или о которых не дослал записи, не закрывать: их конец, может быть, в пути
    const keep = new Set([hello.data.brewId, ...hello.data.brews ?? []].filter(isString))
    record(stream, link, null, brewWrite(device, log, tx => brews.closeUnknown(tx, device, keep, new Date())))
    send(socket, { type: 'welcome', deviceId })
    await touch(agent, log)
    log.info(`агент «${agent.name}» на связи`)

    onMessage = data => handle(link, stream, data)
    for (const data of early.splice(0)) handle(link, stream, data)
    try {
      await closed
    } finally {
      link.accepting = false
      for (const pending of link.commands.values()) pending.reject(new Lost())
      link.commands.clear()
      if (links.get(deviceId) === link) {
        links.delete(deviceId)
        emit(deviceId, { type: 'state', data: snapshot(deviceId) }, log)
      }
      await touch(agent, log)
      log.info(`агент «${agent.name}» отключился`)
    }
  }

  // ── хаб ─────────────────────────────────────────────────────────────────────

  return {
    get closing() {
      return state.closing
    },

    async serve(socket, agent, log) {
      if (state.closing) {
        socket.close(GOING_AWAY, 'сервис останавливается')
        return
      }
      sockets.add(socket)
      const task = session(socket, agent, log).catch((e: unknown) => {
        log.error({ err: e }, `агент «${agent.name}»: соединение сломалось`)
        socket.terminate()
      }).finally(() => {
        sockets.delete(socket)
      })
      serving.add(task)
      try {
        await task
      } finally {
        serving.delete(task)
      }
    },

    subscribe(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },

    owner: deviceId => owners.get(deviceId),
    snapshot,
    online: deviceId => links.has(deviceId),

    command(deviceId, name, args, signal) {
      const link = deviceId ? links.get(deviceId) : undefined
      if (!link || link.socket.readyState !== link.socket.OPEN) return Promise.reject(new Offline())
      const id = link.nextCommand++
      return new Promise<CommandResult>((resolve, reject) => {
        const finish = () => {
          link.commands.delete(id)
          signal?.removeEventListener('abort', onAbort)
        }
        const onAbort = () => {
          finish()
          reject(signal?.reason as Error)
        }
        if (signal?.aborted) {
          reject(signal.reason as Error)
          return
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        link.commands.set(id, {
          resolve: (result) => {
            finish()
            resolve(result)
          },
          reject: (error) => {
            finish()
            reject(error)
          },
        })
        link.socket.send(JSON.stringify({ type: 'command', id, name, args }), (error) => {
          if (!error) return
          finish()
          reject(new Offline())                    // соединение уже закрывается
        })
      })
    },

    async close() {
      state.closing = true
      for (const link of links.values()) link.accepting = false
      for (const stream of streams.values()) flushBatch(stream)
      // очередь дописывается и подтверждается, пока соединения ещё открыты
      await Promise.race([Promise.all([...streams.values()].map(s => s.chain)), sleep(closeTimeoutMs)])
      for (const socket of sockets) socket.close(GOING_AWAY, 'сервис останавливается')
      const all = () => Promise.all([...serving])
      await Promise.race([all(), sleep(closeTimeoutMs)])
      for (const socket of sockets) socket.terminate()
      await all()
    },
  }
}
