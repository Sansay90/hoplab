// Фоновые задачи (план, раздел 5; спецификация — service/app/brewery/ticker.py): планировщик в процессе за маленьким
// интерфейсом Jobs — «запланировать / выполнить». Понадобится второй экземпляр API или очередь с повторами —
// подставляется другая реализация (Postgres SKIP LOCKED, pg-boss), разделы не меняются.
//
// Состояние задач — только в базе: напоминания пересчитываются из плана, журнала и отработанных ключей, поэтому
// перезапуск ничего не теряет — на старте каждая задача проходит сразу и сроки считаются заново. В памяти — лишь
// таймеры: задача идёт раз в everyMs, а знает ближайший срок раньше (nextAt) — к нему (конец паузы варочного дня —
// вовремя, а не на следующем проходе). Задача не накладывается сама на себя: следующий запуск (по таймеру или
// «выполнить сейчас») ждёт окончания предыдущего. Ошибка задачи — в журнал, остальные и следующие запуски идут.
// Остановка (app.close()): новых запусков нет, идущая задача дожидается не дольше closeTimeoutMs (и получает сигнал
// отмены — длинная чистка бросает между порциями); таймеры не держат процесс (unref). Планировщик создаёт main.ts и
// запускает после listen; в тестах он не запущен — задачи выполняются явно (run), гонок с тестом нет.
import { purgeExpiredSessions } from './auth'
import { nextBrewDayAt, remindBrewDay, remindFerment, thinReadings } from './brews'
import type { Deps } from './deps'

export type JobName = 'reminders' | 'brewday' | 'sessions' | 'readings'

interface JobContext {
  /** Отмена на остановке: длинная задача бросает работу между порциями. */
  signal: AbortSignal
  /** Только эта часть (у варочного дня — id партии); без scope — полный проход. */
  scope?: string
}

export interface Job {
  name: JobName
  /** Обычный интервал между проходами, мс. */
  everyMs: number
  /** Ближайший срок раньше обычного прохода (позже now); null — через everyMs. */
  nextAt?: (now: Date) => Promise<Date | null>
  /** Проход; число в ответе — сколько сделано (в журнал, если больше нуля). */
  run: (now: Date, context: JobContext) => Promise<unknown>
}

export interface Jobs {
  /** Запланировать задачу (до start); имя — одно на задачу. */
  schedule: (job: Job) => void
  /** Выполнить задачу сейчас и дождаться (после идущего прохода той же задачи); ошибка — в журнал, не бросает.
   *  now — время прохода (тесты), scope — только эта часть. После остановки — ничего не делает. */
  run: (name: JobName, options?: { now?: Date; scope?: string }) => Promise<void>
  /** Запустить: каждая задача проходит сразу, дальше — по своим срокам. */
  start: () => void
  /** Остановить: новых запусков нет, идущие — дождаться не дольше срока. Повторный вызов ничего не делает. */
  close: () => Promise<void>
}

export interface SchedulerLog {
  info: (message: string) => void
  error: (message: string, error: unknown) => void
}

export interface SchedulerOptions {
  log: SchedulerLog
  /** Свои интервалы задач, мс (тесты). */
  everyMs?: Partial<Record<JobName, number>>
  /** Сколько остановка ждёт идущих задач, мс; по умолчанию 5 с (close-with-grace — 10 с на всё). */
  closeTimeoutMs?: number
}

/** Не чаще: срок «вот-вот» не превращает таймер в цикл (как max(0.5, …) у Python). */
const MIN_DELAY_MS = 500
/** Запас к сроку на округление: проснуться чуть позже срока, а не за миг до него. */
const LATE_MS = 100

interface State {
  job: Job
  everyMs: number
  timer?: NodeJS.Timeout
  tail: Promise<void>
}

export function createScheduler(options: SchedulerOptions): Jobs {
  const { log } = options
  const states = new Map<JobName, State>()
  const abort = new AbortController()
  let started = false
  let closed = false

  /** Следующая работа задачи — после предыдущей: задача не накладывается сама на себя. */
  function enqueue(state: State, work: () => Promise<void>) {
    const next = state.tail.then(work).catch((e: unknown) => log.error(`фоновая задача ${state.job.name}: сбой планировщика`, e))
    state.tail = next
    return next
  }

  async function execute(state: State, now: Date, scope?: string) {
    if (closed) return
    try {
      const done = await state.job.run(now, { signal: abort.signal, ...(scope ? { scope } : {}) })
      if (typeof done === 'number' && done > 0) log.info(`фоновая задача ${state.job.name}: ${done}`)
    } catch (e) {
      log.error(`фоновая задача ${state.job.name}: ошибка`, e)
    }
  }

  /** Поставить таймер задачи: через everyMs или к ближайшему сроку, если он раньше. */
  async function plan(state: State) {
    if (!started || closed) return
    let delay = state.everyMs
    if (state.job.nextAt) {
      const now = new Date()
      try {
        const at = await state.job.nextAt(now)
        if (at) delay = Math.min(delay, Math.max(MIN_DELAY_MS, at.getTime() - now.getTime() + LATE_MS))
      } catch (e) {
        log.error(`фоновая задача ${state.job.name}: ошибка расписания`, e)
      }
    }
    if (closed) return
    clearTimeout(state.timer)
    state.timer = setTimeout(() => {
      state.timer = undefined
      void enqueue(state, () => cycle(state))
    }, delay)
    state.timer.unref()
  }

  async function cycle(state: State, now = new Date(), scope?: string) {
    await execute(state, now, scope)
    await plan(state)
  }

  function stateOf(name: JobName) {
    const state = states.get(name)
    if (!state) throw new Error(`фоновая задача ${name} не запланирована`)
    return state
  }

  return {
    schedule(job) {
      if (states.has(job.name)) throw new Error(`фоновая задача ${job.name} уже запланирована`)
      states.set(job.name, { job, everyMs: options.everyMs?.[job.name] ?? job.everyMs, tail: Promise.resolve() })
    },
    run(name, { now, scope } = {}) {
      const state = stateOf(name)
      if (closed) return Promise.resolve()
      return enqueue(state, () => cycle(state, now, scope))
    },
    start() {
      if (started || closed) return
      started = true
      for (const state of states.values()) void enqueue(state, () => cycle(state))
    },
    async close() {
      if (closed) return
      closed = true
      abort.abort()
      for (const state of states.values()) clearTimeout(state.timer)
      let timeout: NodeJS.Timeout | undefined
      const expired = new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(true), options.closeTimeoutMs ?? 5000)
        timeout.unref()
      })
      const idle = Promise.all([...states.values()].map(s => s.tail)).then(() => false)
      if (await Promise.race([idle, expired])) log.error('остановка: фоновые задачи не закончились в срок', null)
      clearTimeout(timeout)
    },
  }
}

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** Задачи сервиса: напоминания о брожении — раз в 5 мин (как Reminders у Python); таймеры варочного дня — раз в 30 с
 *  и к ближайшему сроку, заодно закрытие брошенных дней (BrewDayTimers); после записи «step» журнал зовёт
 *  run('brewday', { scope: id партии }). Чистки — раз в сутки и на старте: истёкшие сессии и прореживание показаний
 *  старше 30 дней. */
export function scheduleJobs(deps: Deps) {
  const { jobs } = deps
  jobs.schedule({ name: 'reminders', everyMs: 5 * MINUTE, run: now => remindFerment(deps, now) })
  jobs.schedule({
    name: 'brewday', everyMs: 30_000, nextAt: now => nextBrewDayAt(deps, now),
    run: (now, { scope }) => remindBrewDay(deps, now, scope),
  })
  jobs.schedule({ name: 'sessions', everyMs: DAY, run: () => purgeExpiredSessions(deps) })
  jobs.schedule({ name: 'readings', everyMs: DAY, run: (now, { signal }) => thinReadings(deps, now, signal) })
}
