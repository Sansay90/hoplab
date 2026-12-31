// Раздел «пивоварня» без соединений: агенты и токены (и команда agents), пивоварня пользователя, чтение журнала.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { agentOwner, agentsOf, createAgent, currentDevice, eventView, history, recentEvents } from '../src/brewery'
import { formatSeen, runAgents } from '../src/cli/agents-command'
import { loadConfig } from '../src/config'
import { agents, devices, events, readings } from '../src/db/schema'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { newUser } from './support/data'

describeDb('агенты и токены', () => {
  const db = useTestDb()

  it('токен — 43 знака base64url, в базе — только SHA-256 hex (как у Python: старые токены принимаются)', async () => {
    const userId = await newUser(db())
    const token = await createAgent({ db: db() }, userId, 'Дома')
    expect(token).toMatch(/^[\w-]{43}$/)
    const [row] = await db().select().from(agents)
    expect(row).toMatchObject({ userId, name: 'Дома', lastSeenAt: null })
    expect(row?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(JSON.stringify(row)).not.toContain(token)
  })

  it('чей агент: по почте (без учёта регистра), без неё — единственного пользователя', async () => {
    await expect(agentOwner({ db: db() })).rejects.toThrow('пользователей ещё нет — зарегистрируйтесь в интерфейсе')
    const first = await newUser(db(), 'brewer@test.local')
    expect(await agentOwner({ db: db() })).toBe(first)
    const second = await newUser(db(), 'other@test.local')
    await expect(agentOwner({ db: db() })).rejects.toThrow('пользователей несколько — укажите --email')
    expect(await agentOwner({ db: db() }, ' Other@Test.Local ')).toBe(second)
    await expect(agentOwner({ db: db() }, 'nobody@test.local')).rejects.toThrow('нет пользователя с почтой nobody@test.local')
  })

  it('команда agents new|list: токен печатается один раз, список — с временем связи', async () => {
    const config = loadConfig({ DATABASE_URL: testDatabaseUrl() ?? '' })
    const lines: string[] = []
    const out = (line: string) => lines.push(line)
    expect(await runAgents(['new'], config, out)).toBe(1)
    expect(lines.pop()).toBe('пользователей ещё нет — зарегистрируйтесь в интерфейсе')

    const userId = await newUser(db())
    expect(await runAgents(['new', 'Гараж'], config, out)).toBe(0)
    expect(lines.pop()).toMatch(/^[\w-]{43}$/)
    expect(await runAgents(['new', '--email', 'brewer@test.local'], config, out)).toBe(0)
    lines.length = 0
    const seen = new Date(2026, 11, 31, 9, 5)
    await db().update(agents).set({ lastSeenAt: seen })
    await createAgent({ db: db() }, userId, 'Новый')
    expect(await runAgents(['list'], config, out)).toBe(0)
    expect(lines).toEqual(['Гараж · 31.12.2026 09:05', 'Агент · 31.12.2026 09:05', 'Новый · ещё не подключался'])
    expect((await agentsOf({ db: db() }, userId)).map(a => a.name)).toEqual(['Гараж', 'Агент', 'Новый'])

    lines.length = 0
    expect(await runAgents(['list', '--email', 'nobody@test.local'], config, out)).toBe(1)
    expect(lines).toEqual(['нет пользователя с почтой nobody@test.local'])
  })

  it('пивоварня пользователя — последняя заведённая; история и события — только её', async () => {
    const userId = await newUser(db())
    expect(await currentDevice({ db: db() }, userId)).toBeNull()
    const [old] = await db().insert(devices).values({ userId, tuyaId: 'a', name: 'Старая', createdAt: new Date(Date.now() - 60_000) })
      .returning({ id: devices.id })
    const [cur] = await db().insert(devices).values({ userId, tuyaId: 'b', name: 'Новая' }).returning({ id: devices.id })
    expect(await currentDevice({ db: db() }, userId)).toBe(cur?.id)

    const now = Date.now()
    const at = (s: number) => new Date(now - s * 1000)
    await db().insert(readings).values([
      { deviceId: cur!.id, at: at(7200), temp: 10 },                  // старше окна
      { deviceId: cur!.id, at: at(60), temp: 63, target: 65 },
      { deviceId: cur!.id, at: at(30), temp: 64 },
      { deviceId: old!.id, at: at(30), temp: 99 },                    // чужая пивоварня
    ])
    expect(await history({ db: db() }, cur!.id, 3600)).toEqual([
      [at(60).getTime() / 1000, 63, 65], [at(30).getTime() / 1000, 64, null],
    ])
    expect(await history({ db: db() }, null, 3600)).toEqual([])

    await db().insert(events).values([
      { deviceId: cur!.id, at: at(50), kind: 'alert', text: 'Засыпьте солод', data: { alert: 'malt' } },
      { deviceId: cur!.id, at: at(10), kind: 'end', text: 'Программа завершена' },
      { deviceId: old!.id, at: at(5), kind: 'end', text: 'Чужое' },
    ])
    expect(await recentEvents({ db: db() }, cur!.id)).toEqual([
      { kind: 'end', text: 'Программа завершена', at: at(10).getTime() / 1000, alert: null, step: null, addition: null },
      { alert: 'malt', kind: 'alert', text: 'Засыпьте солод', at: at(50).getTime() / 1000, step: null, addition: null },
    ])
    expect(await recentEvents({ db: db() }, cur!.id, 1)).toHaveLength(1)
    expect(await recentEvents({ db: db() }, null)).toEqual([])
  })
})

describe('пивоварня без базы', () => {
  it('событие для API: kind, text, at (unix-секунды) и известные поля data — null, если нет или не той формы', () => {
    expect(eventView({ at: new Date(1_700_000_000_500), kind: 'step', text: 'Шаг 2', data: { step: 2, kind: 'x' } }))
      .toEqual({ step: 2, kind: 'step', text: 'Шаг 2', at: 1_700_000_000.5, alert: null, addition: null })
    expect(eventView({ at: new Date(0), kind: 'start', text: 'старое', data: { step: 'x', alert: 5, addition: { a: 1 } } }))
      .toEqual({ kind: 'start', text: 'старое', at: 0, step: null, alert: null, addition: null })
  })

  it('время связи агента — местное, «ещё не подключался» без него', () => {
    expect(formatSeen(new Date(2026, 0, 2, 3, 4))).toBe('02.01.2026 03:04')
    expect(formatSeen(null)).toBe('ещё не подключался')
  })

  it('agents без действия или с лишним — подсказка и код 1', async () => {
    const lines: string[] = []
    const config = loadConfig({})
    expect(await runAgents([], config, l => lines.push(l))).toBe(1)
    expect(await runAgents(['list', 'лишнее'], config, l => lines.push(l))).toBe(1)
    expect(await runAgents(['--help'], config, l => lines.push(l))).toBe(0)
    expect(lines.every(l => l.includes('agents new'))).toBe(true)
    expect(await runAgents(['new'], config, l => lines.push(l))).toBe(1)
    expect(lines.at(-1)).toBe('не задан DATABASE_URL (переменная окружения или файл .env)')
  })
})
