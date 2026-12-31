// Хаб агентов: соединения по WebSocket /api/agent, последнее состояние пивоварен, запись их журнала, команды.
// Спецификация — service/app/brewery/hub.py; протокол — protocol.ts и agent/README.md.
//
// Соединение открывает агент (токен проверяет routes.ts ещё до upgrade). Первым он шлёт hello (ждём helloTimeoutMs),
// сервис отвечает welcome. Записи агента (всё с seq) пишутся в базу, и только после commit уходит ack — в отличие от
// Python, где ack уходил после постановки в очередь (план node-migration.md, раздел 5).
//
// Инвариант порядка: агент по ack(seq) выбрасывает всё ≤ seq, поэтому всё, что пишется о пивоварне (записи агента,
// модель и ограничения из hello, закрытие варок), идёт одной цепочкой (DeviceStream.chain) строго по порядку приёма,
// и ack(seq) уходит, только когда в базе всё ≤ seq. Показания копятся пачкой и пишутся одним insert раз в
// readingFlushMs (не больше maxBatch строк); перед любой другой записью (и перед ack повтора) пачка сбрасывается.
//
// Повторы: в той же транзакции, что и запись, у пивоварни запоминается «записано всё до seq запуска session»
// (devices.agent_session / agent_seq). Повтор (seq ≤ принятого) не пишется второй раз — подтверждается, когда в базе
// всё до него; после перезапуска сервиса отметка читается из базы при hello, так что запись, чей commit прошёл, а ack
// не дошёл, не задваивается. Запуск агента сменился — номера с начала.
//
// Ошибки: запись не удалась из-за базы (нет связи, таймаут, неизвестный исход commit) — ack не уходит, соединение
// закрывается (1011), агент пришлёт снова. Ошибка в самих данных (не по схеме, Postgres 22xxx и т. п.) — запись
// подтверждается и не пишется, иначе агент повторял бы её вечно (как в Python); пачка показаний с такой строкой
// пишется по одной, отброшенное — с предупреждением в журнале.
//
// Память ограничена: в очереди пивоварни — не больше maxQueue записей, до конца hello — не больше maxEarly сообщений
// (maxEarlyBytes байт); сверх этого чтение сокета ставится на паузу (агент ждёт, TCP держит остальное у него).
//
// Команды не копятся: агента нет на связи или сервис останавливается — Offline (503), связь оборвалась, пока команда
// ждала ответа, — Lost. Остановка (close) — с общим сроком closeTimeoutMs: приём записей и команд прекращается
// (ответы на уже отправленные команды принимаются), очередь дописывается и подтверждается; что к сроку не начато —
// не пишется и не подтверждается (агент пришлёт снова); соединения закрываются кодом 1001. Начатая транзакция
// доходит до конца: пул базы (onClose) закрывается, только когда она вернула соединение.
import type { RawData, WebSocket } from 'ws'
import type { Tx } from '../db'
import type { Deps } from '../deps'
import { AppError, Lost, Offline } from '../errors'
import { touchAgent } from './agents'
import { resolveDevice } from './devices'
import { fromUnix, NO_BREWS } from './journal'
import type { BrewChange, BrewJournal, DeviceRef } from './journal'
import {
  brewFinishedSchema, brewStartedSchema, brewUpdatedSchema, deviceSchema, envelopeSchema, eventSchema, helloSchema,
  readingSchema, resultSchema, snapshotSchema,
} from './protocol'
import type {
  BrewEvent, CommandArgs, CommandName, CommandResult, EventMessage, Hello, ReadingMessage, Snapshot,
} from './protocol'
import { helloDevice, inTransaction, insertEvent, insertReadings, saveSeq, updateDevice } from './queries'
import type { AgentRow, DeviceRow, ReadingRow } from './queries'

const HELLO_TIMEOUT_MS = 10_000
const READING_FLUSH_MS = 1000
// вся остановка хаба — с запасом внутри 10 с close-with-grace (main.ts): после неё ещё закрывается пул базы
const CLOSE_TIMEOUT_MS = 5000
const WRITE_TIMEOUT_MS = 10_000
const CLOSE_FRAME_MS = 100
const MAX_QUEUE = 2000
const MAX_BATCH = 500
const MAX_EARLY = 2000
const MAX_EARLY_BYTES = 8 * 1024 * 1024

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
  /** Общий срок остановки хаба: дописать очередь и закрыть соединения. */
  closeTimeoutMs?: number
  /** statement_timeout транзакции записи. */
  writeTimeoutMs?: number
  /** Записей в очереди пивоварни, сверх которых чтение сокета — на паузе (возобновляется на половине). */
  maxQueue?: number
  /** Показаний в одном insert. */
  maxBatch?: number
  /** Сообщений и байт, которые копятся, пока hello обрабатывается. */
  maxEarly?: number
  maxEarlyBytes?: number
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
  /** Сколько записей пивоварни ждёт записи в базу (наблюдение за очередью). */
  queued(deviceId: string): number
  /** Команда пивоварне через агента → ответ агента { ok, status?, error? }. Offline — агента нет на связи (или сервис
   *  останавливается), Lost — связь оборвалась до ответа. Сколько ждать, решает вызывающий: signal (control.ts). */
  command<N extends CommandName>(
    deviceId: string | null | undefined, name: N, args: CommandArgs<N>, signal?: AbortSignal,
  ): Promise<CommandResult>
  /** Идёт остановка: новых агентов и команд не принимаем. */
  readonly closing: boolean
  /** Остановка в срок closeTimeoutMs: очередь дописывается, соединения закрываются кодом 1001. */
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
  timer: NodeJS.Timeout
}

/** Журнал записи одной пивоварни: цепочка записей по порядку, текущая сессия агента, сколько записей ждёт. */
interface DeviceStream {
  device: DeviceRef
  session: Session
  chain: Promise<void>
  batch: Batch | null
  queued: number
}

type Write = (tx: Tx) => Promise<(() => void) | void>

interface Item {
  session: Session
  epoch: number
  log: HubLog
  /** Номер записи для ack; null — служебная запись (hello). */
  seq: number | null
  /** Сколько принятых записей закрывает (для счётчика очереди). */
  weight: number
  /** Запись в базу (в транзакции вместе с отметкой seq); вернуть то, что сделать после commit. */
  write?: Write
  /** Пачка показаний: при ошибке данных пишется по одной. */
  rows?: ReadingMessage[]
}

const isString = (v: unknown): v is string => typeof v === 'string'

/** Ошибка в самих данных, а не в базе: повтор не поможет — подтвердить и забыть. Это ошибки схемы (ZodError),
 *  отказ предметной области из шва партий (AppError), Postgres 22xxx (данные: число вне диапазона, нулевой байт в
 *  тексте…), 23502 (NOT NULL) и 23514 (check). Остальное — временное: нет связи, таймаут, неизвестный исход commit,
 *  внешний ключ и уникальность (зависят от состояния базы, а не от записи). */
function isPermanent(error: unknown): boolean {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (e instanceof AppError || e.name === 'ZodError') return true
    const code = (e as { code?: unknown }).code
    if (typeof code === 'string' && (code.startsWith('22') || code === '23502' || code === '23514')) return true
  }
  return false
}

function bufferOf(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.isBuffer(data) ? data : Buffer.from(data)
}

function parseJson(data: RawData): unknown {
  try {
    return JSON.parse(bufferOf(data).toString('utf8'))
  } catch {
    return undefined
  }
}

const issues = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
  error.issues.slice(0, 3).map(i => `${i.path.join('.') || '—'}: ${i.message}`).join('; ')

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref())

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function createHub(options: HubOptions): Hub {
  const { db } = options
  const brews = options.brews ?? NO_BREWS
  const helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS
  const readingFlushMs = options.readingFlushMs ?? READING_FLUSH_MS
  const closeTimeoutMs = options.closeTimeoutMs ?? CLOSE_TIMEOUT_MS
  const writeTimeoutMs = options.writeTimeoutMs ?? WRITE_TIMEOUT_MS
  const maxQueue = options.maxQueue ?? MAX_QUEUE
  const maxBatch = options.maxBatch ?? MAX_BATCH
  const maxEarly = options.maxEarly ?? MAX_EARLY
  const maxEarlyBytes = options.maxEarlyBytes ?? MAX_EARLY_BYTES

  const links = new Map<string, Link>()            // id пивоварни → соединение её агента
  const snapshots = new Map<string, Snapshot>()    // id пивоварни → последнее состояние от агента
  const owners = new Map<string, string>()         // id пивоварни → id пользователя (по агенту)
  const streams = new Map<string, DeviceStream>()  // id пивоварни → журнал записи
  const listeners = new Set<HubListener>()
  const sockets = new Set<WebSocket>()             // все открытые соединения, и те, что ещё без hello
  const serving = new Set<Promise<void>>()
  // closing — новых агентов, записей и команд не принимаем; aborted — срок остановки вышел: очередь дальше не пишем
  const state = { closing: false, aborted: false, deadline: 0 }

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

  // ── очередь записи ──────────────────────────────────────────────────────────

  /** Очередь выросла — чтение сокета на паузу, разошлась до половины — снова читать. */
  function pressure(stream: DeviceStream) {
    const link = links.get(stream.device.id)
    if (!link || link.socket.readyState !== link.socket.OPEN) return
    if (stream.queued >= maxQueue && !link.socket.isPaused) link.socket.pause()
    else if (stream.queued <= maxQueue / 2 && link.socket.isPaused) link.socket.resume()
  }

  /** Подтвердить запись — текущему соединению той же сессии агента (номера — в её пределах). */
  function ack(deviceId: string, session: Session, seq: number) {
    const link = links.get(deviceId)
    if (link && link.session === session) send(link.socket, { type: 'ack', seq })
  }

  /** Записано (или осознанно отброшено) всё до seq: отметить и подтвердить. */
  function done(stream: DeviceStream, session: Session, seq: number) {
    session.committed = Math.max(session.committed, seq)
    ack(stream.device.id, session, seq)
  }

  function enqueue(stream: DeviceStream, item: Item) {
    // цепочка не должна оборваться: следующая запись ждёт предыдущую, даже если та сломалась непредвиденно
    stream.chain = stream.chain.then(() => run(stream, item)).catch((e: unknown) => {
      item.log.error({ err: e }, 'запись от агента сломалась')
    })
  }

  /** Транзакция записи: сама запись и отметка «записано всё до seq» — вместе. */
  function transact(stream: DeviceStream, session: Session, seq: number | null, write: Write) {
    return inTransaction(db, async (tx) => {
      const after = await write(tx)
      if (seq !== null && session.id !== null) await saveSeq(tx, stream.device.id, session.id, seq)
      return after
    }, writeTimeoutMs)
  }

  async function run(stream: DeviceStream, item: Item) {
    try {
      // срок остановки вышел или стояло в очереди до сбоя записи — не пишем и не подтверждаем: агент пришлёт снова
      if (state.aborted || item.epoch !== item.session.epoch) return
      if (item.rows) await runBatch(stream, item, item.rows)
      else await runOne(stream, item)
    } finally {
      stream.queued -= item.weight
      pressure(stream)
    }
  }

  async function runOne(stream: DeviceStream, item: Item) {
    let after: (() => void) | undefined
    try {
      if (item.write) after = (await transact(stream, item.session, item.seq, item.write)) ?? undefined
    } catch (e) {
      if (!isPermanent(e)) {
        broken(stream, item, e)
        return
      }
      item.log.warn({ err: e }, `запись агента отброшена (seq ${item.seq ?? '—'}): ${message(e)}`)
    }
    if (item.seq !== null) done(stream, item.session, item.seq)
    after?.()
  }

  /** Пачка показаний одним insert; ошибка в данных — по одной строке: годные пишутся, негодная отбрасывается. */
  async function runBatch(stream: DeviceStream, item: Item, rows: ReadingMessage[]) {
    const last = rows[rows.length - 1]?.seq ?? 0
    try {
      await transact(stream, item.session, last, tx => writeReadings(tx, stream.device, rows))
      done(stream, item.session, last)
      return
    } catch (e) {
      if (!isPermanent(e)) {
        broken(stream, item, e)
        return
      }
      item.log.warn({ err: e }, `пачка показаний не записалась целиком — пишу по одной: ${message(e)}`)
    }
    for (const row of rows) {
      if (state.aborted || item.epoch !== item.session.epoch) return
      try {
        await transact(stream, item.session, row.seq, tx => writeReadings(tx, stream.device, [row]))
      } catch (e) {
        if (!isPermanent(e)) {
          broken(stream, item, e)
          return
        }
        item.log.warn({ err: e }, `показание отброшено (seq ${row.seq}): ${message(e)}`)
      }
      done(stream, item.session, row.seq)
    }
  }

  /** Запись не удалась из-за базы: не подтверждать ни её, ни то, что за ней, — соединение закрыть, агент пришлёт снова. */
  function broken(stream: DeviceStream, item: Item, error: unknown) {
    const { session } = item
    item.log.error({ err: error }, 'запись в базу не удалась — соединение закрыто, агент пришлёт записи снова')
    session.epoch += 1
    session.received = session.committed
    if (stream.batch?.session === session) {
      clearTimeout(stream.batch.timer)
      stream.queued -= stream.batch.readings.length
      stream.batch = null
    }
    const link = links.get(stream.device.id)
    if (link && link.session === session) {
      link.accepting = false
      link.socket.close(INTERNAL, 'запись в базу не удалась')
    }
  }

  /** Пачку показаний — в цепочку: по таймеру, по размеру, перед любой другой записью, при смене сессии и остановке. */
  function flushBatch(stream: DeviceStream) {
    const batch = stream.batch
    if (!batch) return
    clearTimeout(batch.timer)
    stream.batch = null
    enqueue(stream, {
      session: batch.session, epoch: batch.epoch, log: batch.log, seq: batch.readings.at(-1)?.seq ?? null,
      weight: batch.readings.length, rows: batch.readings,
    })
  }

  function addReading(stream: DeviceStream, link: Link, msg: ReadingMessage) {
    const { session } = link
    if (stream.batch && (stream.batch.session !== session || stream.batch.epoch !== session.epoch)) flushBatch(stream)
    stream.batch ??= {
      session, epoch: session.epoch, log: link.log, readings: [],
      timer: setTimeout(() => flushBatch(stream), readingFlushMs),
    }
    stream.batch.readings.push(msg)
    if (stream.batch.readings.length >= maxBatch) flushBatch(stream)
  }

  /** Запись в цепочку после сброса пачки показаний. */
  function record(stream: DeviceStream, link: Link, seq: number | null, weight: number, write?: Write) {
    flushBatch(stream)
    enqueue(stream, { session: link.session, epoch: link.session.epoch, log: link.log, seq, weight, write })
  }

  async function writeReadings(tx: Tx, device: DeviceRef, rows: ReadingMessage[]) {
    const brewIds = new Map<string, string | null>()
    for (const id of new Set(rows.map(r => r.brewId).filter(isString))) brewIds.set(id, await brews.brewOf(tx, device, id))
    await insertReadings(tx, rows.map((r): ReadingRow => ({
      deviceId: device.id, brewId: r.brewId ? brewIds.get(r.brewId) ?? null : null, at: fromUnix(r.at), temp: r.temp,
      target: r.target ?? null, step: r.step ?? null, status: r.status ?? null,
    })))
  }

  function writeEvent(device: DeviceRef, msg: EventMessage, log: HubLog): Write {
    return async (tx) => {
      const { kind, text, at, ...rest } = msg.data
      const extra = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined))
      const brewId = msg.brewId ? await brews.brewOf(tx, device, msg.brewId) : null
      await insertEvent(tx, {
        deviceId: device.id, brewId, at: fromUnix(at), kind, text, data: Object.keys(extra).length ? extra : null,
      })
      const changes = brewId ? await brews.eventWritten(tx, device, brewId, msg.data) : []
      return () => {
        emit(device.id, { type: 'event', data: msg.data, brewing: brewId !== null }, log)
        emitBrews(device.id, changes, log)
      }
    }
  }

  function brewWrite(device: DeviceRef, log: HubLog, fn: (tx: Tx) => Promise<BrewChange[]>): Write {
    return async (tx) => {
      const changes = await fn(tx)
      return () => emitBrews(device.id, changes, log)
    }
  }

  // ── сообщения соединения ────────────────────────────────────────────────────

  function handle(link: Link, stream: DeviceStream, data: RawData) {
    const raw = parseJson(data)
    const envelope = envelopeSchema.safeParse(raw)
    if (!envelope.success) {
      link.log.warn(`агент «${link.agent.name}»: сообщение не разобрано`)
      return
    }
    const { type, seq } = envelope.data
    if (type === 'result') {                       // ответы на отправленные команды — и при остановке, до закрытия
      const parsed = resultSchema.safeParse(raw)
      const pending = parsed.success && typeof parsed.data.id === 'number' ? link.commands.get(parsed.data.id) : undefined
      if (parsed.success && pending) pending.resolve(parsed.data)
      return
    }
    if (!link.accepting) return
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
    if (seq === undefined) {
      link.log.warn(`агент «${link.agent.name}»: неизвестное сообщение ${type}`)
      return
    }
    stream.queued += 1
    accept(link, stream, raw, type, seq)
    pressure(stream)
  }

  function accept(link: Link, stream: DeviceStream, raw: unknown, type: string, seq: number) {
    const { session } = link
    if (seq <= session.received) {                // уже принято — повтор после переподключения
      record(stream, link, seq, 1)
      return
    }
    session.received = seq                         // до записи: повтор по новому соединению не пройдёт
    const device = link.device
    const log = link.log
    const invalid = (error: { issues: { path: PropertyKey[]; message: string }[] }) => {
      log.warn(`агент «${link.agent.name}»: ${type} (seq ${seq}) не по схеме — ${issues(error)}`)
      record(stream, link, seq, 1)                  // и сломанное подтверждаем — иначе вечный повтор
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
        if (msg.success) record(stream, link, seq, 1, writeEvent(device, msg.data, log))
        else invalid(msg.error)
        return
      }
      case 'brewStarted': {
        const msg = brewStartedSchema.safeParse(raw)
        if (msg.success) record(stream, link, seq, 1, brewWrite(device, log, tx => brews.started(tx, device, msg.data)))
        else invalid(msg.error)
        return
      }
      case 'brewUpdated': {
        const msg = brewUpdatedSchema.safeParse(raw)
        if (msg.success) record(stream, link, seq, 1, brewWrite(device, log, tx => brews.updated(tx, device, msg.data)))
        else invalid(msg.error)
        return
      }
      case 'brewFinished': {
        const msg = brewFinishedSchema.safeParse(raw)
        if (msg.success) record(stream, link, seq, 1, brewWrite(device, log, tx => brews.finished(tx, device, msg.data)))
        else invalid(msg.error)
        return
      }
      case 'device': {
        const msg = deviceSchema.safeParse(raw)
        if (msg.success) {
          record(stream, link, seq, 1, tx => updateDevice(tx, device.id, { model: msg.data.model, limits: msg.data.limits }))
        } else {
          invalid(msg.error)
        }
        return
      }
      default:
        log.warn(`агент «${link.agent.name}»: неизвестная запись ${type}`)
        record(stream, link, seq, 1)
    }
  }

  /** Первое сообщение: hello — или undefined, если соединение закрылось или агент молчал helloTimeoutMs. */
  function firstMessage(socket: WebSocket, early: RawData[]): Promise<RawData | undefined> {
    return new Promise((resolve) => {
      const finish = (data?: RawData) => {
        clearTimeout(timer)
        socket.off('message', onMessage)
        socket.off('close', onClose)
        resolve(data)
      }
      const onMessage = () => finish(early.shift())
      const onClose = () => finish()
      const timer = setTimeout(() => finish(), helloTimeoutMs)
      socket.on('message', onMessage)
      socket.on('close', onClose)
    })
  }

  /** Сессия агента по hello: та же, что в памяти, — с отметкой из базы, если она дальше (после сбоя записи исход
   *  commit мог быть неизвестен); новая — отметка из базы, если там тот же запуск (сервис перезапускали), иначе с нуля. */
  function streamOf(device: DeviceRef, sessionId: string | null, row: DeviceRow): DeviceStream {
    const savedSeq = sessionId !== null && row.agentSession === sessionId ? row.agentSeq : 0
    const fresh = (): Session => ({ id: sessionId, received: savedSeq, committed: savedSeq, epoch: 0 })
    let stream = streams.get(device.id)
    if (!stream) {
      stream = { device, session: fresh(), chain: Promise.resolve(), batch: null, queued: 0 }
      streams.set(device.id, stream)
    } else if (stream.session.id !== sessionId) {  // агент перезапущен — номера с начала
      flushBatch(stream)
      stream.session = fresh()
    } else {
      stream.session.received = Math.max(stream.session.received, savedSeq)
      stream.session.committed = Math.max(stream.session.committed, savedSeq)
    }
    stream.device = device
    return stream
  }

  async function resolve(socket: WebSocket, agent: AgentRow, log: HubLog, hello: Hello) {
    try {
      return await resolveDevice({ db }, agent, hello)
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
    if (state.closing && Date.now() >= state.deadline) return  // срок остановки вышел — база вот-вот закроется
    try {
      await touchAgent({ db }, agent.id)
    } catch (e) {
      log.error({ err: e }, `агент «${agent.name}»: время связи не записалось`)
    }
  }

  /** Соединение закрылось: ожидающие команды — Lost, «не в сети» — подписчикам; сразу, не дожидаясь базы. */
  function disconnected(link: Link) {
    link.accepting = false
    for (const pending of link.commands.values()) pending.reject(new Lost())
    link.commands.clear()
    if (links.get(link.device.id) === link) {
      links.delete(link.device.id)
      emit(link.device.id, { type: 'state', data: snapshot(link.device.id) }, link.log)
    }
  }

  async function session(socket: WebSocket, agent: AgentRow, log: HubLog) {
    const early: RawData[] = []
    const earlySize = { bytes: 0 }
    let onMessage = (data: RawData) => {
      early.push(data)
      earlySize.bytes += bufferOf(data).length
      // пока hello обрабатывается, агент шлёт неподтверждённое — копим не больше предела, дальше ждёт он
      if (early.length >= maxEarly || earlySize.bytes >= maxEarlyBytes) socket.pause()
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
    const at = new Date()                          // момент hello: им закрываются варки, о которых агент не знает
    const row = await resolve(socket, agent, log, hello.data)
    if (!row) return
    if (socket.readyState !== socket.OPEN) return
    if (state.closing) {
      socket.close(GOING_AWAY, 'сервис останавливается')
      return
    }

    const deviceId = row.id
    const device: DeviceRef = { id: deviceId, userId: agent.userId, agentId: agent.id }
    owners.set(deviceId, agent.userId)
    const stream = streamOf(device, hello.data.session ?? null, row)
    const link: Link = {
      socket, agent, device, session: stream.session, log, accepting: true, commands: new Map(), nextCommand: 1,
    }
    const old = links.get(deviceId)
    links.set(deviceId, link)
    if (old) {                                     // тот же агент переподключился — старое соединение лишнее
      old.accepting = false
      old.socket.close(NORMAL, 'агент подключился заново')
    }
    const gone = closed.then(() => disconnected(link))

    // модель и ограничения из hello, закрытие варок — в очередь, после записей прежнего соединения; варки, которые агент
    // ещё ведёт или о которых не дослал записи, не закрывать: их конец, может быть, в пути
    const keep = new Set([hello.data.brewId, ...hello.data.brews ?? []].filter(isString))
    const { model, limits } = hello.data
    record(stream, link, null, 0, async (tx) => {
      await helloDevice(tx, deviceId, { agentId: agent.id, model, limits })
      const changes = await brews.closeUnknown(tx, device, keep, at)
      return () => emitBrews(deviceId, changes, log)
    })
    send(socket, { type: 'welcome', deviceId })
    log.info(`агент «${agent.name}» на связи`)

    onMessage = data => handle(link, stream, data)
    for (const data of early.splice(0)) handle(link, stream, data)
    if (socket.isPaused && stream.queued < maxQueue) socket.resume()
    pressure(stream)
    await touch(agent, log)
    await gone
    await touch(agent, log)
    log.info(`агент «${agent.name}» отключился`)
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
    queued: deviceId => streams.get(deviceId)?.queued ?? 0,

    command(deviceId, name, args, signal) {
      const link = deviceId ? links.get(deviceId) : undefined
      if (state.closing || !link || link.socket.readyState !== link.socket.OPEN) return Promise.reject(new Offline())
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
      if (state.closing) return
      state.closing = true
      state.deadline = Date.now() + closeTimeoutMs
      const left = () => Math.max(0, state.deadline - Date.now())
      for (const link of links.values()) link.accepting = false
      for (const stream of streams.values()) flushBatch(stream)
      // очередь дописывается и подтверждается, пока соединения открыты (и ответы на команды ещё принимаются)
      await Promise.race([Promise.all([...streams.values()].map(s => s.chain)), sleep(left())])
      state.aborted = true                         // что к сроку не начато — не пишется: агент пришлёт снова
      for (const socket of sockets) socket.close(GOING_AWAY, 'сервис останавливается')
      // кадр закрытия должен успеть уйти: агент различает 1001 и обрыв, хоть и переподключается в обоих случаях
      await Promise.race([Promise.all([...serving]), sleep(Math.max(left(), CLOSE_FRAME_MS))])
      for (const socket of sockets) socket.terminate()
    },
  }
}
