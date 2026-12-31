// Гонки и атомарность входа на настоящем Postgres: параллельные запросы через Promise.all, одна транзакция на
// несколько таблиц, порядок блокировок (service/app/auth/*.py — спецификация смысла, поведение при гонках — здесь).
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import pg from 'pg'
import { expect, it, vi } from 'vitest'
import * as passwords from '../src/auth/passwords'
import { authTokens, sessions, users } from '../src/db/schema'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { createClient, createOutbox, makeApp } from './helpers'

// hashPassword считаем вызовы: негодная ссылка сброса не должна доходить до scrypt
vi.mock('../src/auth/passwords', async (importOriginal) => {
  const original = await importOriginal<typeof passwords>()
  return { ...original, hashPassword: vi.fn(original.hashPassword) }
})

describeDb('гонки входа', () => {
  const db = useTestDb()

  async function setup(env: Record<string, string> = {}) {
    const outbox = createOutbox()
    const app = await makeApp(env, db(), { mailer: outbox.mailer })
    return { app, outbox, client: () => createClient(app) }
  }
  const many = <T>(n: number, make: (i: number) => Promise<T>) => Promise.all([...Array<unknown>(n)].map((_, i) => make(i)))
  const resetTokens = (outbox: ReturnType<typeof createOutbox>) =>
    outbox.letters.flatMap(letter => /\/reset\?token=(\S+)/.exec(letter.text)?.[1] ?? [])

  /** Триггер, который роняет вставку в таблицу: проверка, что запись нескольких таблиц — одна транзакция. */
  async function failInserts(table: string, body: () => Promise<void>) {
    const pool = db().$client
    await pool.query('create or replace function fail_insert() returns trigger language plpgsql as $$ begin raise exception \'boom\'; end $$')
    await pool.query(`create trigger fail_insert before insert on ${table} for each row execute function fail_insert()`)
    try {
      await body()
    } finally {
      await pool.query(`drop trigger if exists fail_insert on ${table}`)
    }
  }

  // ── регистрация ─────────────────────────────────────────────────────────────

  it('на пустой базе одновременные регистрации дают одного администратора', async () => {
    const { client } = await setup()
    const results = await many(6, i => client().signup(`u${i}@test.local`))
    expect(results.every(r => r.status === 200)).toBe(true)
    // роль выдана одному; права у него появятся с подтверждением почты — пока все видят себя пользователями
    expect(results.filter(r => r.body.role === 'admin')).toHaveLength(0)
    expect(await db().select().from(users).where(eq(users.role, 'admin'))).toHaveLength(1)
  })

  /** Токен подтверждения из письма на этот адрес. */
  const verifyTokenOf = (outbox: ReturnType<typeof createOutbox>, to: string) =>
    outbox.letters.flatMap(letter => (letter.to === to ? /\/verify\?token=(\S+)/.exec(letter.text)?.[1] ?? [] : []))[0]

  it('одновременные регистрации и подтверждения у себя на ПК: данные до входа достаются ровно одному', async () => {
    const { client, outbox } = await setup()
    const legacyId = randomUUID()
    await db().insert(users).values({ id: legacyId, name: 'Владелец' })
    const results = await many(5, i => client().signup(`u${i}@test.local`))
    expect(results.every(r => r.status === 200)).toBe(true)
    expect(results.map(r => r.body.id)).not.toContain(legacyId) // регистрация данные до входа не трогает
    expect(await db().select().from(users).where(eq(users.role, 'admin'))).toHaveLength(1)
    const verified = await many(5, i => client().post('/auth/verify', { token: verifyTokenOf(outbox, `u${i}@test.local`) }))
    expect(verified.map(r => r.status)).toEqual(Array<number>(5).fill(200))
    expect(verified.filter(r => r.body.id === legacyId)).toHaveLength(1)
    const rows = await db().select().from(users)
    expect(rows).toHaveLength(5)
    expect(rows.filter(r => r.role === 'admin').map(r => r.id)).toEqual([legacyId])
    expect(new Set(rows.map(r => r.email)).size).toBe(5)
  })

  it('два администратора из ADMIN_EMAILS подтверждают одновременно: данные до входа получает один', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'a@test.local,b@test.local' })
    const legacyId = randomUUID()
    await db().insert(users).values({ id: legacyId, name: 'Владелец' })
    for (let round = 0; round < 3; round++) {
      if (round) {
        await db().delete(users)
        await db().insert(users).values({ id: legacyId, name: 'Владелец' })
        outbox.letters.length = 0
      }
      const signed = await many(2, i => client().signup(i ? 'b@test.local' : 'a@test.local'))
      expect(signed.map(r => r.body.id)).not.toContain(legacyId)
      const verified = await many(2, i => client().post('/auth/verify', { token: verifyTokenOf(outbox, i ? 'b@test.local' : 'a@test.local') }))
      expect(verified.map(r => r.status)).toEqual([200, 200])
      expect(verified.filter(r => r.body.id === legacyId)).toHaveLength(1)
      const rows = await db().select().from(users)
      expect(rows.map(r => r.role)).toEqual(['admin', 'admin'])
      expect(rows.map(r => r.email).toSorted()).toEqual(['a@test.local', 'b@test.local'])
    }
  })

  it('одна почта одновременно: одна регистрация, остальные — 400 с русским текстом, не 500', async () => {
    const { client } = await setup()
    const results = await many(6, () => client().signup('same@test.local'))
    expect(results.map(r => r.status).toSorted()).toEqual([200, ...Array<number>(5).fill(400)])
    for (const res of results.filter(r => r.status === 400)) expect(res.body.detail).toMatch(/почта/)
    expect(await db().select().from(users)).toHaveLength(1)
  })

  it('один ник одновременно: одна регистрация, остальные — 400 «ник занят»', async () => {
    const { client } = await setup()
    const results = await many(6, i => client().signup(`n${i}@test.local`, 'password123', 'Общий_ник'))
    expect(results.map(r => r.status).toSorted()).toEqual([200, ...Array<number>(5).fill(400)])
    for (const res of results.filter(r => r.status === 400)) expect(res.body.detail).toBe('этот ник занят — придумайте другой')
  })

  it('регистрация — одна транзакция: упала вставка ссылки — аккаунта, сессии и письма нет, повтор проходит', async () => {
    const { client, outbox } = await setup()
    const legacyId = randomUUID()
    await db().insert(users).values({ id: legacyId, name: 'Владелец' })
    await failInserts('auth_tokens', async () => {
      expect((await client().signup('owner@test.local')).status).toBe(500)
    })
    expect(await db().select().from(users)).toMatchObject([{ id: legacyId, email: null, passwordHash: null }])
    expect(await db().select().from(sessions)).toHaveLength(0)
    expect(outbox.letters).toHaveLength(0)
    const again = await client().signup('owner@test.local') // не «почта уже зарегистрирована»
    expect(again.status).toBe(200)
    expect(again.body.role).toBe('user') // администратор — с подтверждением почты
    expect(await db().select().from(users).where(eq(users.role, 'admin'))).toMatchObject([{ email: 'owner@test.local' }])
    expect(outbox.letters).toHaveLength(1)
  })

  // ── сброс пароля ────────────────────────────────────────────────────────────

  it('сброс — одна транзакция: не вышло создать сессию — пароль прежний, ссылка живая', async () => {
    const { client, outbox } = await setup()
    const c = client()
    await c.signup('owner@test.local', 'password123')
    await c.post('/auth/forgot', { email: 'owner@test.local' })
    const token = outbox.link('reset')
    await failInserts('sessions', async () => {
      expect((await client().post('/auth/reset', { token, password: 'newpassword1' })).status).toBe(500)
    })
    expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'newpassword1' })).status).toBe(401)
    expect((await c.get('/auth/me')).status).toBe(200) // прежний вход не закрыт
    expect((await client().post('/auth/reset', { token, password: 'newpassword1' })).status).toBe(200) // ссылка не потрачена
  })

  it('после сброса остальные ссылки сброса этого человека не работают, чужие — работают', async () => {
    const { client, outbox } = await setup()
    const c = client()
    await c.signup('owner@test.local', 'password123')
    await client().signup('other@test.local', 'password123')
    await c.post('/auth/forgot', { email: 'owner@test.local' })
    await c.post('/auth/forgot', { email: 'owner@test.local' })
    await c.post('/auth/forgot', { email: 'other@test.local' })
    const [first, second, others] = resetTokens(outbox)
    expect((await client().post('/auth/reset', { token: second, password: 'newpassword1' })).status).toBe(200)
    expect((await client().post('/auth/reset', { token: first, password: 'hackedpass12' })).status).toBe(400)
    expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'newpassword1' })).status).toBe(200)
    expect((await client().post('/auth/reset', { token: others, password: 'otherpass123' })).status).toBe(200)
  })

  it('одна ссылка сброса, много запросов сразу: сработает один, сессия одна', async () => {
    const { client, outbox } = await setup()
    await client().signup('owner@test.local', 'password123')
    await client().post('/auth/forgot', { email: 'owner@test.local' })
    const token = outbox.link('reset')
    const results = await many(5, () => client().post('/auth/reset', { token, password: 'newpassword1' }))
    expect(results.map(r => r.status).toSorted()).toEqual([200, 400, 400, 400, 400])
    expect(await db().select().from(sessions)).toHaveLength(1)
  })

  it('две разные ссылки сброса одного человека сразу: сработает одна, без дедлока', async () => {
    const { client, outbox } = await setup()
    await client().signup('owner@test.local', 'password123')
    await client().post('/auth/forgot', { email: 'owner@test.local' })
    await client().post('/auth/forgot', { email: 'owner@test.local' })
    const [first, second] = resetTokens(outbox)
    const results = await Promise.all([
      client().post('/auth/reset', { token: first, password: 'firstpassword1' }),
      client().post('/auth/reset', { token: second, password: 'secondpassword1' }),
    ])
    expect(results.map(r => r.status).toSorted()).toEqual([200, 400])
    expect(await db().select().from(sessions)).toHaveLength(1)
  })

  it('негодная ссылка сброса отклоняется до scrypt', async () => {
    const { client, outbox } = await setup()
    await client().signup('owner@test.local', 'password123')
    await client().post('/auth/forgot', { email: 'owner@test.local' })
    const token = outbox.link('reset')
    const hash = vi.mocked(passwords.hashPassword)
    hash.mockClear()
    expect((await client().post('/auth/reset', { token: 'нет-такой-ссылки', password: 'newpassword1' })).status).toBe(400)
    await db().execute(sql`update auth_tokens set expires_at = now() - interval '1 second' where kind = 'reset'`)
    expect((await client().post('/auth/reset', { token, password: 'newpassword1' })).status).toBe(400)
    await db().update(authTokens).set({ expiresAt: new Date(Date.now() + 3_600_000), usedAt: new Date() }).where(eq(authTokens.kind, 'reset'))
    expect((await client().post('/auth/reset', { token, password: 'newpassword1' })).status).toBe(400)
    expect(hash).not.toHaveBeenCalled()
    await db().update(authTokens).set({ usedAt: null }).where(eq(authTokens.kind, 'reset'))
    expect((await client().post('/auth/reset', { token, password: 'newpassword1' })).status).toBe(200) // годная — считается
    expect(hash).toHaveBeenCalledTimes(1)
  })

  it('вход по старому паролю не переживает сброс: пароль сменили между проверкой и созданием сессии', async () => {
    const { client } = await setup()
    await client().signup('owner@test.local', 'password123')
    const newHash = await passwords.hashPassword('newpassword1')
    // второе соединение держит строку пользователя (как транзакция сброса), вход упирается в неё после проверки пароля
    const holder = new pg.Client({ connectionString: testDatabaseUrl() })
    await holder.connect()
    try {
      await holder.query('begin')
      await holder.query('select id from users where email = $1 for update', ['owner@test.local'])
      const login = client().post('/auth/login', { email: 'owner@test.local', password: 'password123' })
      await new Promise(resolve => setTimeout(resolve, 500)) // scrypt входа уже прошёл, вставка сессии ждёт блокировку
      await holder.query('update users set password_hash = $1 where email = $2', [newHash, 'owner@test.local'])
      await holder.query('delete from sessions')
      await holder.query('commit')
      const res = await login
      expect(res.status).toBe(401)
      expect(res.body.detail).toBe('неверная почта или пароль')
    } finally {
      await holder.end()
    }
    expect(await db().select().from(sessions)).toHaveLength(0)
    expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'newpassword1' })).status).toBe(200)
  })

  // ── роли ────────────────────────────────────────────────────────────────────

  async function twoAdmins() {
    const { client } = await setup()
    const [a, b] = [client(), client()]
    const meA = (await a.signup('a@test.local')).body
    const meB = (await b.signup('b@test.local')).body
    // права администратора — с подтверждённой почтой
    await db().update(users).set({ emailVerifiedAt: new Date() })
    await db().update(users).set({ role: 'admin' }).where(eq(users.id, meB.id))
    return { a, b, meA, meB, reset: async () => {
      await db().update(users).set({ role: 'admin' })
    } }
  }

  it('двое разжалуют друг друга сразу: без 500, у одного получилось, второй уже не администратор', async () => {
    const { a, b, meA, meB, reset } = await twoAdmins()
    for (let round = 0; round < 4; round++) {
      await reset()
      const results = await Promise.all([
        a.put(`/admin/users/${meB.id}/role`, { role: 'user' }),
        b.put(`/admin/users/${meA.id}/role`, { role: 'user' }),
      ])
      expect(results.map(r => r.status).toSorted()).toEqual([200, 403])
      expect(results.find(r => r.status === 403)?.body.detail).toBe('нужны права администратора')
      expect(await db().select().from(users).where(eq(users.role, 'admin'))).toHaveLength(1)
    }
  })

  it('двое разжалуют себя сразу: последний администратор остаётся (409)', async () => {
    const { a, b, meA, meB, reset } = await twoAdmins()
    for (let round = 0; round < 4; round++) {
      await reset()
      const results = await Promise.all([
        a.put(`/admin/users/${meA.id}/role`, { role: 'user' }),
        b.put(`/admin/users/${meB.id}/role`, { role: 'user' }),
      ])
      expect(results.map(r => r.status).toSorted()).toEqual([200, 409])
      expect(await db().select().from(users).where(eq(users.role, 'admin'))).toHaveLength(1)
    }
  })

  it('разжалованный администратор, чей запрос стоял в очереди, получает 403', async () => {
    const { a, b, meA, meB } = await twoAdmins()
    const holder = new pg.Client({ connectionString: testDatabaseUrl() })
    await holder.connect()
    try {
      await holder.query('begin')
      await holder.query('select pg_advisory_xact_lock(7301002)') // чужая смена ролей идёт
      const queued = b.put(`/admin/users/${meA.id}/role`, { role: 'user' })
      await new Promise(resolve => setTimeout(resolve, 300))
      await holder.query('update users set role = \'user\' where id = $1', [meB.id]) // пока ждал, B разжаловали
      await holder.query('commit')
      expect((await queued).status).toBe(403)
    } finally {
      await holder.end()
    }
    expect((await a.get('/admin/users')).status).toBe(200)
  })
})
