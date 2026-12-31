// Планировщик фоновых задач (src/scheduler.ts; спецификация — service/app/brewery/ticker.py, test_brewday.py::
// test_step_timers про _pause): на старте — проход сразу, дальше раз в интервал или к ближайшему сроку; задача не
// накладывается сама на себя; ошибка одной не мешает другим; остановка дожидается идущей и не запускает новых;
// таймеры не держат процесс. Чистки: истёкшие сессии и прореживание показаний старше 30 дней.
import { and, asc, eq, isNull } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { READINGS_KEEP_DAYS, thinReadings } from '../src/brews'
import { createDb } from '../src/db'
import { brews, devices, readings, sessions, users } from '../src/db/schema'
import { createScheduler } from '../src/scheduler'
import type { Job, JobName, SchedulerLog } from '../src/scheduler'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { createClient, createTestJobs, makeApp } from './helpers'
import { shortRecipe } from './recipe'

function journal() {
  const errors: string[] = []
  const infos: string[] = []
  const log: SchedulerLog = { info: m => void infos.push(m), error: m => void errors.push(m) }
  return { log, errors, infos }
}

/** Задача-подмена: считает запуски и время, может ждать (gate) или падать. */
function fakeJob(name: JobName, everyMs: number, extra: Partial<Job> = {}) {
  const runs: { at: number; scope?: string }[] = []
  let active = 0
  let most = 0
  const job: Job = {
    name, everyMs,
    run: async (now, { scope }) => {
      active += 1
      most = Math.max(most, active)
      runs.push({ at: now.getTime(), ...(scope ? { scope } : {}) })
      try {
        await extra.run?.(now, { signal: new AbortController().signal })
      } finally {
        active -= 1
      }
    },
    ...(extra.nextAt ? { nextAt: extra.nextAt } : {}),
  }
  return { job, runs, most: () => most }
}

describe('планировщик', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('на старте — проход сразу, дальше раз в интервал; не запущен — сам ничего не делает', async () => {
    vi.useFakeTimers()
    const { log } = journal()
    const jobs = createScheduler({ log })
    const a = fakeJob('reminders', 1000)
    jobs.schedule(a.job)
    await vi.advanceTimersByTimeAsync(5000)
    expect(a.runs).toHaveLength(0)                                       // не запущен (как в тестах)
    jobs.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(a.runs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2500)
    expect(a.runs).toHaveLength(3)
    await jobs.close()
  })

  it('свой интервал задачи (тесты); выполнить сейчас — с now и scope', async () => {
    vi.useFakeTimers()
    const jobs = createScheduler({ log: journal().log, everyMs: { reminders: 100 } })
    const a = fakeJob('reminders', 300_000)
    jobs.schedule(a.job)
    await jobs.run('reminders', { now: new Date(42_000), scope: 'партия' })
    expect(a.runs).toEqual([{ at: 42_000, scope: 'партия' }])
    jobs.start()
    await vi.advanceTimersByTimeAsync(350)
    expect(a.runs.length).toBeGreaterThanOrEqual(4)
    await jobs.close()
  })

  it('ближайший срок раньше интервала — проснуться к нему (с запасом), но не чаще чем через 0,5 с', async () => {
    vi.useFakeTimers()
    const { log } = journal()
    const jobs = createScheduler({ log })
    let deadline: number | null = Date.now() + 10_000
    const a = fakeJob('brewday', 600_000, { nextAt: () => Promise.resolve(deadline === null ? null : new Date(deadline)) })
    jobs.schedule(a.job)
    jobs.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(a.runs).toHaveLength(1)
    deadline = null
    await vi.advanceTimersByTimeAsync(10_050)
    expect(a.runs).toHaveLength(1)                                       // срок + 100 мс запаса
    await vi.advanceTimersByTimeAsync(100)
    expect(a.runs).toHaveLength(2)
    deadline = Date.now() + 10                                            // «вот-вот» — не чаще 0,5 с
    await jobs.run('brewday')                                             // после прохода срок считается заново
    await vi.advanceTimersByTimeAsync(400)
    expect(a.runs).toHaveLength(3)
    deadline = null
    await vi.advanceTimersByTimeAsync(200)
    expect(a.runs).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(599_000)                           // срока нет — по интервалу
    expect(a.runs).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(1500)
    expect(a.runs).toHaveLength(5)
    await jobs.close()
  })

  it.each([
    ['Invalid Date', () => new Date(Number.NaN)],
    ['за пределами Date', () => new Date(8.64e15 + 1)],
    ['в прошлом', () => new Date(Date.now() - 1000)],
    ['дальше интервала', () => new Date(Date.now() + 10 * 60_000)],
  ])('срок %s — обычный интервал, таймер не крутится вхолостую', async (_, next) => {
    vi.useFakeTimers()
    const jobs = createScheduler({ log: journal().log })
    const a = fakeJob('brewday', 60_000, { nextAt: () => Promise.resolve(next()) })
    jobs.schedule(a.job)
    jobs.start()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(a.runs).toHaveLength(1)                                       // только проход на старте
    await vi.advanceTimersByTimeAsync(1500)
    expect(a.runs).toHaveLength(2)
    await jobs.close()
  })

  it('ручной запуск со scope не отодвигает назначенный общий проход (срок партии A не теряется из-за шага в B)', async () => {
    vi.useFakeTimers()
    const jobs = createScheduler({ log: journal().log })
    const deadlineA = Date.now() + 10_000
    // срок A виден, только пока он впереди (как r.at > now у таймеров варочного дня)
    const a = fakeJob('brewday', 30_000, { nextAt: now => Promise.resolve(now.getTime() < deadlineA ? new Date(deadlineA) : null) })
    jobs.schedule(a.job)
    jobs.start()
    await vi.advanceTimersByTimeAsync(10_050)                            // общий проход назначен на срок + 100 мс
    await jobs.run('brewday', { scope: 'B' })                             // шаг в партии B — уже после срока A
    await vi.advanceTimersByTimeAsync(100)
    expect(a.runs.map(r => r.scope ?? 'общий')).toEqual(['общий', 'B', 'общий'])
    expect(a.runs[2]!.at).toBeLessThanOrEqual(deadlineA + 150)
    await jobs.run('brewday', { scope: 'B' })                             // а более ранний срок ручной запуск приближает
    await jobs.close()
  })

  it('ждать не дольше waitMs: зависший проход не держит того, кто ждёт; работа доделывается сама', async () => {
    vi.useFakeTimers()
    const jobs = createScheduler({ log: journal().log })
    let finished = false
    jobs.schedule({ name: 'brewday', everyMs: 60_000, run: () => new Promise((resolve) => {
      setTimeout(() => {
        finished = true
        resolve(0)
      }, 10_000)
    }) })
    let answered = false
    void jobs.run('brewday', { scope: 'B', waitMs: 2000 }).then(() => { answered = true })
    await vi.advanceTimersByTimeAsync(1999)
    expect(answered).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    expect({ answered, finished }).toEqual({ answered: true, finished: false })
    await vi.advanceTimersByTimeAsync(8000)
    expect(finished).toBe(true)
    await jobs.close()
  })

  it('остановка: первый вызов (preClose) отменяет сразу, второй (onClose) дожидается того же', async () => {
    vi.useFakeTimers()
    const jobs = createScheduler({ log: journal().log })
    let aborted = false
    jobs.schedule({ name: 'readings', everyMs: 100, run: (_now, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted = true })
      setTimeout(resolve, 1000)
    }) })
    jobs.start()
    await vi.advanceTimersByTimeAsync(10)
    const first = jobs.close()
    expect(aborted).toBe(true)
    let second = false
    void jobs.close().then(() => { second = true })
    await vi.advanceTimersByTimeAsync(500)
    expect(second).toBe(false)                                           // второй тоже ждёт идущую задачу
    await vi.advanceTimersByTimeAsync(500)
    await first
    expect(second).toBe(true)
  })

  it('задача не накладывается сама на себя: следующий запуск ждёт окончания предыдущего', async () => {
    vi.useFakeTimers()
    const jobs = createScheduler({ log: journal().log })
    const a = fakeJob('readings', 100, { run: () => new Promise<void>(resolve => setTimeout(resolve, 1000)) })
    jobs.schedule(a.job)
    jobs.start()
    const extra = [jobs.run('readings'), jobs.run('readings', { scope: 'x' })]
    await vi.advanceTimersByTimeAsync(5000)
    await Promise.all(extra)
    expect(a.runs.length).toBeGreaterThanOrEqual(3)
    expect(a.most()).toBe(1)
    const closing = jobs.close()                                         // идущий проход доработает
    await vi.advanceTimersByTimeAsync(1000)
    await closing
  })

  it('ошибка задачи и её расписания — в журнал; другие задачи и следующие запуски идут', async () => {
    vi.useFakeTimers()
    const { log, errors, infos } = journal()
    const jobs = createScheduler({ log })
    const bad = fakeJob('reminders', 1000, {
      run: () => Promise.reject(new Error('упала')),
      nextAt: () => Promise.reject(new Error('расписание упало')),
    })
    const good: Job = { name: 'sessions', everyMs: 1000, run: () => Promise.resolve(3) }
    const goodRuns = vi.spyOn(good, 'run')
    jobs.schedule(bad.job)
    jobs.schedule(good)
    jobs.start()
    await vi.advanceTimersByTimeAsync(2100)
    expect(bad.runs).toHaveLength(3)                                     // интервал — несмотря на ошибки
    expect(goodRuns).toHaveBeenCalledTimes(3)
    expect(errors).toContain('фоновая задача reminders: ошибка')
    expect(errors).toContain('фоновая задача reminders: ошибка расписания')
    expect(infos).toContain('фоновая задача sessions: 3')                // сделанное — в журнал
    await jobs.run('reminders')                                          // «выполнить сейчас» тоже не бросает
    await jobs.close()
  })

  it('остановка: идущая задача дожидается и получает отмену, новых запусков нет', async () => {
    vi.useFakeTimers()
    const jobs = createScheduler({ log: journal().log })
    let aborted = false
    let finished = false
    const job: Job = {
      name: 'readings', everyMs: 100,
      run: (_now, { signal }) => new Promise((resolve) => {
        signal.addEventListener('abort', () => { aborted = true })
        setTimeout(() => {
          finished = true
          resolve(0)
        }, 1000)
      }),
    }
    const spy = vi.spyOn(job, 'run')
    jobs.schedule(job)
    jobs.start()
    await vi.advanceTimersByTimeAsync(10)
    const closing = jobs.close()
    await vi.advanceTimersByTimeAsync(1000)
    await closing
    expect({ aborted, finished }).toEqual({ aborted: true, finished: true })
    await vi.advanceTimersByTimeAsync(10_000)
    await jobs.run('readings')                                           // после остановки — ничего
    expect(spy).toHaveBeenCalledTimes(1)
    await jobs.close()                                                   // повтор — ничего
  })

  it('остановка ждёт не дольше срока', async () => {
    vi.useFakeTimers()
    const { log, errors } = journal()
    const jobs = createScheduler({ log, closeTimeoutMs: 2000 })
    jobs.schedule({ name: 'readings', everyMs: 100, run: () => new Promise(() => undefined) })   // зависла
    jobs.start()
    await vi.advanceTimersByTimeAsync(10)
    const closing = jobs.close()
    await vi.advanceTimersByTimeAsync(2000)
    await closing
    expect(errors).toEqual(['остановка: фоновые задачи не закончились в срок'])
  })

  it('таймеры не держат процесс (unref)', async () => {
    const timers: NodeJS.Timeout[] = []
    const real = globalThis.setTimeout
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const t = real(fn, ms)
      timers.push(t)
      return t
    }) as typeof setTimeout)
    const jobs = createScheduler({ log: journal().log })
    jobs.schedule({ name: 'sessions', everyMs: 3_600_000, run: () => Promise.resolve() })
    jobs.start()
    await jobs.run('sessions')
    spy.mockRestore()
    expect(timers.length).toBeGreaterThan(0)
    expect(timers.every(t => !t.hasRef())).toBe(true)
    await jobs.close()
  })

  it('имя задачи — одно; незапланированную выполнить нельзя', () => {
    const jobs = createScheduler({ log: journal().log })
    jobs.schedule({ name: 'sessions', everyMs: 1000, run: () => Promise.resolve() })
    expect(() => jobs.schedule({ name: 'sessions', everyMs: 1000, run: () => Promise.resolve() })).toThrow(/уже запланирована/)
    expect(() => jobs.run('readings')).toThrow(/не запланирована/)
  })
})

describeDb('фоновые чистки и остановка', () => {
  const db = useTestDb()
  const DAY_MS = 86_400_000
  const MIN_MS = 60_000

  async function owner() {
    const [user] = await db().insert(users).values({ email: 'a@test.local', name: 'a' }).returning({ id: users.id })
    return user!.id
  }

  it('ночная чистка: истёкшие сессии удаляются, живые остаются', async () => {
    const app = await makeApp({}, db())
    const userId = await owner()
    const soon = new Date(Date.now() + DAY_MS)
    await db().insert(sessions).values([
      { userId, tokenHash: 'истекла', expiresAt: new Date(Date.now() - 1000) },
      { userId, tokenHash: 'жива', expiresAt: soon },
    ])
    await app.deps.jobs.run('sessions')
    expect((await db().select({ tokenHash: sessions.tokenHash }).from(sessions)).map(s => s.tokenHash)).toEqual(['жива'])
  })

  it('прореживание: старше 30 дней — первая точка минуты по партии; свежее и молодые партии — как есть; повтор — ничего', async () => {
    const userId = await owner()
    const [device] = await db().insert(devices).values({ userId, tuyaId: 't-1', name: 'Easy Brew' }).returning({ id: devices.id })
    const deviceId = device!.id
    const now = new Date('2026-12-31T12:00:00Z')
    const old = new Date(now.getTime() - 40 * DAY_MS)                    // ровно на начале минуты
    const done = { status: 'finished', endedAt: old, dayEndedAt: old }
    const [oldBrew] = await db().insert(brews).values({ userId, name: 'Старая', source: 'device', deviceId, startedAt: old, ...done }).returning({ id: brews.id })
    const [young] = await db().insert(brews).values({ userId, name: 'Молодая', source: 'device', deviceId, startedAt: new Date(now.getTime() - 5 * DAY_MS) }).returning({ id: brews.id })
    const series = (start: Date, count: number, brewId: string | null, temp = 20) =>
      Array.from({ length: count }, (_, i) => ({ deviceId, brewId, at: new Date(start.getTime() + i * 2000), temp: temp + i / 10, target: 65, step: 1, status: 'heating' }))
    await db().insert(readings).values([
      ...series(old, 150, oldBrew!.id),                                  // 5 минут по 2 с — останется 5 точек
      ...series(new Date(old.getTime() + 5 * MIN_MS), 30, null),           // без партии, минута — 1 точка
      ...series(new Date(old.getTime() + DAY_MS + 30_000), 60, oldBrew!.id), // через сутки, с середины минуты: 2 минуты + хвост
      ...series(new Date(old.getTime() + 2 * DAY_MS), 30, young!.id),     // старые точки молодой партии — не трогаем
      ...series(new Date(now.getTime() - DAY_MS), 90, oldBrew!.id),       // свежие — не трогаем
    ])
    const before = await db().$count(readings)
    expect(before).toBe(360)
    const deleted = await thinReadings({ db: db() }, now, { batch: 40 })   // порциями по 40 строк
    expect(deleted).toBe(145 + 29 + 57)
    expect(await db().$count(readings)).toBe(before - deleted)
    const kept = await db().select().from(readings).where(eq(readings.brewId, oldBrew!.id)).orderBy(asc(readings.at))
    expect(kept.slice(0, 5).map(r => (r.at.getTime() - old.getTime()) / 1000)).toEqual([0, 60, 120, 180, 240])   // первая точка минуты
    expect(kept[0]).toMatchObject({ temp: 20, target: 65, step: 1, status: 'heating' })                        // настоящая точка
    expect(await db().$count(readings, isNull(readings.brewId))).toBe(1)
    expect(await db().$count(readings, eq(readings.brewId, young!.id))).toBe(30)
    expect(await db().$count(readings, and(eq(readings.brewId, oldBrew!.id)))).toBe(5 + 3 + 90)
    expect(await thinReadings({ db: db() }, now)).toBe(0)                // повтор — ничего
    expect(READINGS_KEEP_DAYS).toBe(30)
    const stop = new AbortController()
    stop.abort()
    expect(await thinReadings({ db: db() }, new Date(now.getTime() + 60 * DAY_MS), { signal: stop.signal })).toBe(0)   // остановка — бросить
  })

  it('прореживание не трогает партии с идущей программой и открытым варочным днём', async () => {
    const userId = await owner()
    const [device] = await db().insert(devices).values({ userId, tuyaId: 't-2', name: 'Easy Brew' }).returning({ id: devices.id })
    const deviceId = device!.id
    const now = new Date('2026-12-31T12:00:00Z')
    const old = new Date(now.getTime() - 31 * DAY_MS)
    const [running] = await db().insert(brews).values({ userId, name: 'Идёт', source: 'device', deviceId, startedAt: old, status: 'running', dayEndedAt: old }).returning({ id: brews.id })
    const [open] = await db().insert(brews).values({ userId, name: 'День идёт', source: 'manual', startedAt: old, status: 'finished' }).returning({ id: brews.id })
    const minute = (brewId: string) => Array.from({ length: 30 }, (_, i) => ({ deviceId, brewId, at: new Date(old.getTime() + i * 2000), temp: 20 }))
    await db().insert(readings).values([...minute(running!.id), ...minute(open!.id)])
    expect(await thinReadings({ db: db() }, now)).toBe(0)
    expect(await db().$count(readings)).toBe(60)
    await db().update(brews).set({ status: 'finished', endedAt: old }).where(eq(brews.id, running!.id))   // программа кончилась
    expect(await thinReadings({ db: db() }, now)).toBe(29)
  })

  it('прореживание идёт только по суткам с показаниями: точка в 1970 году не даёт тысяч запросов', async () => {
    const userId = await owner()
    const [device] = await db().insert(devices).values({ userId, tuyaId: 't-3', name: 'Easy Brew' }).returning({ id: devices.id })
    const deviceId = device!.id
    const now = new Date('2026-12-31T12:00:00Z')
    const old = new Date(now.getTime() - 40 * DAY_MS)
    await db().insert(readings).values([
      { deviceId, at: new Date(0), temp: 20 },
      ...Array.from({ length: 30 }, (_, i) => ({ deviceId, at: new Date(old.getTime() + i * 2000), temp: 20 })),
    ])
    const pool = db().$client
    const queries = vi.spyOn(pool, 'query')
    const connects = vi.spyOn(pool, 'connect')
    try {
      expect(await thinReadings({ db: db() }, now)).toBe(29)
      expect(queries.mock.calls.length + connects.mock.calls.length).toBeLessThan(20)    // а не ~20 000 суток с 1970-го
    } finally {
      queries.mockRestore()
      connects.mockRestore()
    }
  })

  /** Своя транзакция на отдельном соединении держит строку партии под замком, пока не отпустят. */
  async function holding(sql: string, params: unknown[]) {
    const client = await db().$client.connect()
    await client.query('begin')
    await client.query(sql, params)
    return { release: async () => { await client.query('rollback'); client.release() } }
  }

  it('чужой замок на брошенной партии: запись шага в другой партии отвечает быстро, остановка не виснет', async () => {
    const { jobs, logged } = createTestJobs()
    const app = await makeApp({}, createDb(testDatabaseUrl() ?? ''), { jobs })
    try {
      const brewer = createClient(app)
      await brewer.signup('brewer@test.local')
      const rid = (await brewer.post('/recipes', shortRecipe)).body.id as string
      const stale = (await brewer.post('/brews', { recipeId: rid, startedAt: Date.now() / 1000 - 40 * 3600 })).body.id as string
      await db().update(brews).set({ dayEndedAt: null, status: 'running', endedAt: null }).where(eq(brews.id, stale))   // брошенный день
      const bid = (await brewer.post('/brews', { recipeId: rid })).body.id as string
      const lock = await holding('select 1 from brews where id = $1 for update', [stale])
      try {
        const pass = jobs.run('brewday')                                  // общий проход встанет на замке брошенной партии
        await new Promise(r => setTimeout(r, 200))
        const t = Date.now()
        const res = await brewer.post(`/brews/${bid}/entries`, { kind: 'step', value: 3 })
        expect(res.status).toBe(200)
        expect(Date.now() - t).toBeLessThan(2800)                         // ждёт проход не дольше 2 с
        await pass                                                         // проход упал по lock_timeout, а не висит
        expect(logged.some(l => l.level === 'error' && l.message === 'фоновая задача brewday: ошибка')).toBe(true)
        void jobs.run('brewday')                                          // снова встаёт на замке — и тут остановка
        await new Promise(r => setTimeout(r, 200))
        const closing = Date.now()
        await app.close()
        expect(Date.now() - closing).toBeLessThan(4500)
      } finally {
        await lock.release()
      }
    } finally {
      await app.close()
    }
  }, 20_000)

  it('app.close() дожидается идущих задач до закрытия базы: запущенный планировщик останавливается без ошибок', async () => {
    const { jobs, logged } = createTestJobs()
    const app = await makeApp({}, createDb(testDatabaseUrl() ?? ''), { jobs })
    jobs.start()                                                          // все задачи сразу идут в базу
    await app.close()
    expect(logged.filter(l => l.level === 'error')).toEqual([])
    await jobs.run('reminders')                                           // остановлен — ничего не делает и не падает
  })
})
