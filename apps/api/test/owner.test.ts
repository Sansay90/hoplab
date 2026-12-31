// Команда оператора `owner <почта>`: данные, заведённые до входа (учётка без почты из старой установки), получает их
// владелец — учётке назначается его почта, пароль он задаёт через «Забыли пароль»; id и данные остаются на месте.
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { runOwner } from '../src/cli/owner-command'
import { loadConfig } from '../src/config'
import { recipes, users } from '../src/db/schema'
import { describeDb, testDatabaseUrl, useTestDb } from './db'
import { createClient, createOutbox, makeApp } from './helpers'

describeDb('команда owner', () => {
  const db = useTestDb()

  /** Запуск команды с настройками env → код выхода и напечатанное. */
  async function owner(argv: string[], env: Record<string, string> = {}) {
    const lines: string[] = []
    const code = await runOwner(argv, loadConfig({ DATABASE_URL: testDatabaseUrl() ?? '', ...env }), line => lines.push(line))
    return { code, text: lines.join('\n') }
  }

  async function legacyOwner() {
    const id = randomUUID()
    await db().insert(users).values({ id, name: 'Владелец' })
    await db().insert(recipes).values({ userId: id, name: 'Старый рецепт', doc: { name: 'Старый рецепт' } })
    return id
  }

  it('назначает почту учётке без почты; владелец задаёт пароль через «Забыли пароль» и видит свои данные', async () => {
    const outbox = createOutbox()
    const app = await makeApp({}, db(), { mailer: outbox.mailer })
    const legacyId = await legacyOwner()
    const first = createClient(app)
    await first.signup('first@test.local')                     // кто-то зарегистрировался раньше — данные не его
    expect(await owner([' Owner@Test.local '])).toMatchObject({ code: 0, text: expect.stringContaining('owner@test.local') })
    expect(await db().select().from(users).where(eq(users.id, legacyId)))
      .toMatchObject([{ email: 'owner@test.local', emailVerifiedAt: null, passwordHash: null, role: 'admin', name: 'Владелец' }])
    // пароля нет — войти нельзя, а «Забыли пароль» неподтверждённой учётке без пароля письмо шлёт
    const c = createClient(app)
    expect((await c.post('/auth/login', { email: 'owner@test.local', password: 'password123' })).status).toBe(401)
    expect((await c.post('/auth/forgot', { email: 'owner@test.local' })).status).toBe(200)
    const reset = await c.post('/auth/reset', { token: outbox.link('reset'), password: 'ownerpass123' })
    expect(reset.body).toMatchObject({ id: legacyId, email: 'owner@test.local', emailVerified: true, role: 'admin', name: 'Владелец' })
    expect((await c.get('/recipes?mine=true')).body.map((r: { name: string }) => r.name)).toEqual(['Старый рецепт'])
    expect((await first.get('/recipes')).body).toEqual([])
    expect((await createClient(app).post('/auth/login', { email: 'owner@test.local', password: 'ownerpass123' })).body.id).toBe(legacyId)
  })

  it('роль администратора — если адрес в ADMIN_EMAILS или список пуст', async () => {
    const legacyId = await legacyOwner()
    expect((await owner(['other@test.local'], { ADMIN_EMAILS: 'boss@test.local' })).code).toBe(0)
    expect(await db().select().from(users).where(eq(users.id, legacyId))).toMatchObject([{ role: 'user' }])
    await db().update(users).set({ email: null })
    expect((await owner(['boss@test.local'], { ADMIN_EMAILS: 'boss@test.local' })).code).toBe(0)
    expect(await db().select().from(users).where(eq(users.id, legacyId))).toMatchObject([{ role: 'admin' }])
  })

  it('отказы: учётки без почты нет, их несколько, почта занята или не похожа на адрес, нет аргумента', async () => {
    expect(await owner(['a@test.local'])).toEqual({ code: 1, text: 'учётки без почты нет — данные до входа уже у владельца или их не было' })
    await legacyOwner()
    await db().insert(users).values({ email: 'taken@test.local' })
    expect(await owner(['Taken@test.local'])).toEqual({ code: 1, text: 'почта taken@test.local уже занята другой учёткой' })
    expect(await owner(['не-почта'])).toEqual({ code: 1, text: 'не-почта — не похоже на адрес почты' })
    expect((await owner([])).code).toBe(1)
    expect((await owner(['a@test.local', 'b@test.local'])).code).toBe(1)
    expect((await owner(['--help'])).code).toBe(0)
    await db().insert(users).values({ name: 'Ещё один' })
    expect(await owner(['a@test.local'])).toEqual({ code: 1, text: 'учёток без почты несколько — непонятно, чьи данные; назначьте почту вручную в базе' })
    expect(await db().select().from(users).where(eq(users.email, 'a@test.local'))).toEqual([])
  })
})
