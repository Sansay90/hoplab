// Данные для тестов пивоварни: пользователи, агенты, что записано в журнал.
import { asc, eq } from 'drizzle-orm'
import { createAgent } from '../../src/brewery'
import type { Db } from '../../src/db'
import { agents, devices, equipment, events, readings, users } from '../../src/db/schema'

export async function newUser(db: Db, email = 'brewer@test.local') {
  const [u] = await db.insert(users).values({ email, name: email.split('@')[0] }).returning({ id: users.id })
  if (!u) throw new Error('пользователь не записался')
  return u.id
}

/** Пользователь и токен его агента. */
export async function newAgent(db: Db, email = 'brewer@test.local', name = 'Тест') {
  const userId = await newUser(db, email)
  return { userId, token: await createAgent({ db }, userId, name) }
}

export const temps = async (db: Db) =>
  (await db.select({ temp: readings.temp }).from(readings).orderBy(asc(readings.id))).map(r => r.temp)

export const readingRows = (db: Db) => db.select().from(readings).orderBy(asc(readings.id))
export const eventRows = (db: Db) => db.select().from(events).orderBy(asc(events.id))
export const deviceRows = (db: Db) => db.select().from(devices)
export const equipmentRows = (db: Db) => db.select().from(equipment)
export const agentRow = async (db: Db, userId: string) => (await db.select().from(agents).where(eq(agents.userId, userId)))[0]
