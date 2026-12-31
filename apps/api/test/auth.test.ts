// Вход по почте: регистрация, письма со ссылками, новый пароль, выход, лимиты, чужой сайт, данные до входа
// (service/tests/test_auth.py).
import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { purgeExpiredSessions } from '../src/auth'
import { pushSubscriptions, recipes, sessions, users } from '../src/db/schema'
import { createAuthLimits } from '../src/throttle'
import { describeDb, useTestDb } from './db'
import { deref } from './openapi'
import { createClient, createOutbox, makeApp } from './helpers'
import { shortRecipe } from './recipe'

describeDb('вход по почте', () => {
  const db = useTestDb()

  async function setup(env: Record<string, string> = {}) {
    const outbox = createOutbox()
    const app = await makeApp(env, db(), { mailer: outbox.mailer })
    return { app, outbox, client: () => createClient(app) }
  }

  it('регистрация: проверка данных', async () => {
    const { client } = await setup()
    const c = client()
    expect((await c.signup('нет-собаки')).status).toBe(400)
    expect((await c.signup('a@test.local', '123')).status).toBe(400)
    expect((await c.get('/auth/me')).status).toBe(401)
    expect((await c.post('/auth/register', { email: 'a@test.local' })).status).toBe(422)
  })

  it('регистрация и подтверждение почты', async () => {
    const { client, outbox } = await setup()
    const c = client()
    const res = await c.signup('Owner@Test.local')
    expect(res.status).toBe(200)
    // первый у себя на ПК получает роль администратора, права — с подтверждением почты
    expect(res.body).toMatchObject({ email: 'owner@test.local', emailVerified: false, role: 'user', name: null, avatar: null })
    expect((await client().signup('owner@test.local')).status).toBe(400) // почта занята

    const token = outbox.link('verify')
    expect(token).toBeTruthy()
    expect((await c.post('/auth/verify', { token })).body.emailVerified).toBe(true)
    expect((await c.post('/auth/verify', { token })).status).toBe(400) // ссылка одноразовая
    expect((await c.get('/auth/me')).body).toMatchObject({ emailVerified: true, role: 'admin' })
    expect(outbox.letters[0]?.subject).toBe('Подтвердите почту — Hoplab')
  })

  it('регистрация не забирает учётку без почты (данные до входа): ни сразу, ни после подтверждения почты', async () => {
    const { client, outbox } = await setup()
    const legacyId = randomUUID()
    await db().insert(users).values({ id: legacyId, name: 'Владелец' })
    const [old] = await db().insert(recipes).values({ userId: legacyId, name: 'Старый рецепт', doc: { name: 'Старый рецепт' } }).returning()
    const owner = client()
    const me = (await owner.signup('owner@test.local')).body
    expect(me.id).not.toBe(legacyId)
    expect((await owner.get('/recipes')).body).toEqual([])
    expect((await owner.get(`/recipes/${old!.id}`)).status).toBe(404)
    // первый у себя на ПК — администратор (учётка без почты не в счёт), но данные до входа ему не переходят
    expect((await owner.post('/auth/verify', { token: outbox.link('verify') })).body).toMatchObject({ id: me.id, role: 'admin' })
    expect((await owner.get('/recipes')).body).toEqual([])
    expect((await owner.get(`/recipes/${old!.id}`)).status).toBe(404)
    expect(await db().select().from(users).where(eq(users.id, legacyId))).toMatchObject([{ email: null, passwordHash: null }])
    expect((await client().signup('second@test.local')).body.role).toBe('user')
  })

  it('ADMIN_EMAILS: и администратор из списка учётку без почты не забирает', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'boss@test.local' })
    const legacyId = randomUUID()
    await db().insert(users).values({ id: legacyId, name: 'Владелец' })
    const c = client()
    const boss = (await c.signup('Boss@test.local')).body
    expect(boss.id).not.toBe(legacyId)
    expect((await c.post('/auth/verify', { token: outbox.link('verify') })).body).toMatchObject({ id: boss.id, role: 'admin' })
    expect(await db().select().from(users).where(eq(users.id, legacyId))).toMatchObject([{ email: null }])
  })

  it('ADMIN_EMAILS: права администратора — только после подтверждения почты', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'boss@test.local', APP_URL: 'https://brew.example' })
    // кто-то зарегистрировался на адрес из списка, а почта не его: прав нет, пока по ссылке из письма не подтвердят
    const boss = client()
    expect((await boss.signup('boss@test.local')).body).toMatchObject({ role: 'user', emailVerified: false })
    const token = outbox.link('verify')
    expect((await boss.get('/admin/users')).status).toBe(403)
    const other = client()
    await other.signup('other@test.local')
    const rid = (await other.post('/recipes', shortRecipe)).body.id
    await db().update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, 'other@test.local'))
    await other.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect((await boss.delete(`/recipes/${rid}`)).status).toBe(403) // модерация — тоже права администратора
    // и после повторного входа — тоже нет
    const again = client()
    expect((await again.post('/auth/login', { email: 'boss@test.local', password: 'password123' })).body.role).toBe('user')
    expect((await again.get('/admin/users')).status).toBe(403)

    // подтвердили с сессии этой же учётки: пароль знает и ящиком владеет — остаётся эта сессия, остальные закрыты
    expect((await boss.post('/auth/verify', { token })).body).toMatchObject({ role: 'admin', emailVerified: true, passwordReset: false })
    expect((await boss.get('/auth/me')).body).toMatchObject({ role: 'admin', emailVerified: true })
    expect((await boss.get('/admin/users')).status).toBe(200)
    expect((await again.get('/admin/users')).status).toBe(401)
    expect((await boss.delete(`/recipes/${rid}`)).status).toBe(200)
    expect((await client().post('/auth/login', { email: 'boss@test.local', password: 'password123' })).status).toBe(200)
  })

  it('ADMIN_EMAILS: чужой зарегистрировался на адрес, владелец подтвердил из письма — пароль и входы чужого отозваны', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'boss@test.local', APP_URL: 'https://brew.example' })
    const stranger = client()
    await stranger.signup('boss@test.local', 'strangerpass1')
    const token = outbox.link('verify')
    const owner = client()                                   // владелец ящика открыл ссылку у себя, без входа
    const res = await owner.post('/auth/verify', { token })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ email: 'boss@test.local', emailVerified: true, role: 'admin', passwordReset: true })
    expect(res.headers['set-cookie']).toBeUndefined()
    expect((await stranger.get('/auth/me')).status).toBe(401)
    expect((await stranger.get('/admin/users')).status).toBe(401)
    expect(await db().select().from(sessions)).toHaveLength(0)
    const login = await client().post('/auth/login', { email: 'boss@test.local', password: 'strangerpass1' })
    expect([login.status, login.body.detail]).toEqual([401, 'неверная почта или пароль'])
    // пароль заново — через «Забыли пароль»: письмо идёт владельцу ящика
    await owner.post('/auth/forgot', { email: 'boss@test.local' })
    const reset = await owner.post('/auth/reset', { token: outbox.link('reset'), password: 'ownerpass123' })
    expect(reset.body).toMatchObject({ role: 'admin', emailVerified: true })
    expect((await owner.get('/admin/users')).status).toBe(200)
  })

  it('подписки push: подтверждение администратора из чужого браузера и новый пароль их удаляют, своё подтверждение — нет', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'boss@test.local,second@test.local', APP_URL: 'https://brew.example' })
    const subscribe = (userId: string, endpoint: string) =>
      db().insert(pushSubscriptions).values({ userId, endpoint: `https://fcm.googleapis.com/fcm/send/${endpoint}`, p256dh: 'p', auth: 'a' })
    const count = async (userId: string) => (await db().select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))).length
    // чужой подписал свой браузер до подтверждения — владелец ящика подтвердил у себя: подписка удалена вместе с входами
    const stranger = (await client().signup('boss@test.local', 'strangerpass1')).body
    await subscribe(stranger.id, 'stranger')
    expect((await client().post('/auth/verify', { token: outbox.link('verify') })).body.passwordReset).toBe(true)
    expect(await count(stranger.id)).toBe(0)
    // подтвердил сам, из своей учётки, — его подписка остаётся
    const own = client()
    const second = (await own.signup('second@test.local')).body
    await subscribe(second.id, 'own')
    expect((await own.post('/auth/verify', { token: outbox.link('verify') })).body.passwordReset).toBe(false)
    expect(await count(second.id)).toBe(1)
    // новый пароль закрывает прежние входы — и их подписки (новый вход подпишется заново)
    await own.post('/auth/forgot', { email: 'second@test.local' })
    expect((await client().post('/auth/reset', { token: outbox.link('reset'), password: 'newpassword1' })).status).toBe(200)
    expect(await count(second.id)).toBe(0)
  })

  it('подтверждение обычной учётки ничего не отзывает — и с чужого браузера', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'boss@test.local', APP_URL: 'https://brew.example' })
    const user = client()
    await user.signup('plain@test.local')
    const second = client()
    await second.post('/auth/login', { email: 'plain@test.local', password: 'password123' })
    const res = await client().post('/auth/verify', { token: outbox.link('verify') })
    expect(res.body).toMatchObject({ role: 'user', emailVerified: true, passwordReset: false })
    expect((await user.get('/auth/me')).status).toBe(200)
    expect((await second.get('/auth/me')).status).toBe(200)
    expect((await client().post('/auth/login', { email: 'plain@test.local', password: 'password123' })).status).toBe(200)
  })

  it('в интернете (APP_URL задан) без ADMIN_EMAILS первый — не администратор', async () => {
    const { client } = await setup({ APP_URL: 'https://brew.example' })
    expect((await client().signup('first@test.local')).body.role).toBe('user')
  })

  it('ссылки из писем ведут на APP_URL', async () => {
    const { client, outbox } = await setup({ APP_URL: 'https://brew.example/' })
    await client().signup('a@test.local')
    expect(outbox.letters[0]?.text).toContain('https://brew.example/verify?token=')
  })

  it('без APP_URL адрес сайта — только свой ПК, чужой Origin — ошибка', async () => {
    const { client, outbox } = await setup()
    const c = client()
    const ok = await c.post('/auth/register', { email: 'a@test.local', password: 'password123' }, { origin: 'http://localhost:3001' })
    expect(ok.status).toBe(200)
    expect(outbox.letters[0]?.text).toContain('http://localhost:3001/verify?token=')
    // чужой адрес по Host при обычном запросе без Origin: ссылка на чужой сайт невозможна
    const bad = await client().request('POST', '/auth/forgot', { email: 'a@test.local' }, { host: 'evil.example' })
    expect(bad.status).toBe(500)
    expect(bad.body.detail).toBe('на сервере не задан APP_URL — адрес сайта для ссылок в письмах')
  })

  it('cookie: httpOnly, SameSite=Lax, path=/, 30 дней; Secure — по X-Forwarded-Proto', async () => {
    const { app } = await setup({ FORWARDED_ALLOW_IPS: '*' })
    const body = { email: 'a@test.local', password: 'password123' }
    const plain = await app.inject({ method: 'POST', url: '/api/auth/register', payload: body })
    const header = String(plain.headers['set-cookie'])
    expect(header).toMatch(/^hoplab_session=[\w-]{43};/)
    expect(header).toContain('HttpOnly')
    expect(header).toContain('SameSite=Lax')
    expect(header).toContain('Path=/')
    expect(header).toContain(`Max-Age=${30 * 86400}`)
    expect(header).not.toContain('Secure')
    const secure = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: body, headers: { 'x-forwarded-proto': 'https' },
    })
    expect(String(secure.headers['set-cookie'])).toContain('Secure')
  })

  it('сессию продлевают не чаще раза в час, и cookie вместе с ней', async () => {
    const { client } = await setup()
    const c = client()
    const me = (await c.signup('daily@test.local')).body
    const token = c.cookie?.split('=')[1] ?? ''
    const touch = async (ago: number) => {
      await db().execute(sql`update sessions set last_seen_at = now() - make_interval(secs => ${ago}), expires_at = now() + interval '1 day'`)
    }
    const fresh = await c.get('/auth/me')
    expect(fresh.headers['set-cookie']).toBeUndefined() // только что заходил
    await touch(3660)
    const renewed = await c.get('/auth/me')
    expect(String(renewed.headers['set-cookie'])).toContain(`hoplab_session=${token}`)
    const [row] = await db().select().from(sessions).where(eq(sessions.userId, me.id))
    expect(row && row.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000)
    expect((await c.get('/auth/me')).headers['set-cookie']).toBeUndefined() // раз в час
  })

  it('два одновременных запроса продлевают сессию один раз: Set-Cookie ровно у одного', async () => {
    const { client } = await setup()
    const c = client()
    await c.signup('twice@test.local')
    await db().execute(sql`update sessions set last_seen_at = now() - interval '2 hours', expires_at = now() + interval '1 day'`)
    const results = await Promise.all([...Array<unknown>(4)].map(() => c.get('/auth/me')))
    expect(results.every(r => r.status === 200)).toBe(true)
    expect(results.filter(r => r.headers['set-cookie'] !== undefined)).toHaveLength(1)
  })

  it('истёкшая сессия — гость', async () => {
    const { client } = await setup()
    const c = client()
    await c.signup('old@test.local')
    await db().execute(sql`update sessions set expires_at = now() - interval '1 second'`)
    expect((await c.get('/auth/me')).status).toBe(401)
  })

  it('чистка истёкших сессий', async () => {
    const { client } = await setup()
    const [alive, gone] = [client(), client()]
    await alive.signup('a@test.local')
    await gone.signup('b@test.local')
    await db().execute(sql`update sessions set expires_at = now() - interval '1 day' where user_id = (select id from users where email = 'b@test.local')`)
    expect(await purgeExpiredSessions({ db: db() })).toBe(1)
    expect((await alive.get('/auth/me')).status).toBe(200)
    expect(await db().select().from(sessions)).toHaveLength(1)
  })

  it('новый пароль по ссылке: прежние входы закрываются', async () => {
    const { client, outbox } = await setup()
    const c = client()
    await c.signup('owner@test.local', 'password123')
    const old = client()
    expect((await old.post('/auth/login', { email: 'owner@test.local', password: 'password123' })).status).toBe(200)

    expect((await c.post('/auth/forgot', { email: 'nobody@test.local' })).status).toBe(200) // ответ тот же, что и для своей
    expect(outbox.link('reset')).toBeUndefined()
    expect((await c.post('/auth/forgot', { email: 'owner@test.local' })).body).toEqual({ ok: true })
    const token = outbox.link('reset')
    expect((await c.post('/auth/reset', { token, password: 'newpassword1' })).status).toBe(200)
    expect((await c.get('/auth/me')).status).toBe(200) // новый пароль — сразу вход
    expect((await old.get('/auth/me')).status).toBe(401) // прежние входы закрыты
    expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'password123' })).status).toBe(401)
    expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'newpassword1' })).status).toBe(200)
    expect((await c.post('/auth/reset', { token, password: 'x'.repeat(9) })).status).toBe(400) // ссылка использована
  })

  it('короткий пароль не тратит ссылку', async () => {
    const { client, outbox } = await setup()
    const c = client()
    await c.signup('owner@test.local')
    await c.post('/auth/forgot', { email: 'owner@test.local' })
    const token = outbox.link('reset')
    expect((await c.post('/auth/reset', { token, password: '123' })).status).toBe(400)
    expect((await c.post('/auth/reset', { token, password: 'longenough1' })).status).toBe(200)
  })

  it('просроченная ссылка не работает', async () => {
    const { client, outbox } = await setup()
    const c = client()
    await c.signup('owner@test.local')
    await db().execute(sql`update auth_tokens set expires_at = now() - interval '1 second'`)
    expect((await c.post('/auth/verify', { token: outbox.link('verify') })).status).toBe(400)
    expect((await c.post('/auth/verify', { token: 'мусор' })).body.detail).toBe('ссылка устарела или уже использована — запросите новую')
  })

  it('повторное письмо подтверждения', async () => {
    const { client, outbox } = await setup()
    const c = client()
    expect((await c.post('/auth/verify/resend')).status).toBe(401)
    await c.signup('owner@test.local')
    expect((await c.post('/auth/verify/resend')).body).toEqual({ ok: true })
    expect(outbox.letters).toHaveLength(2)
    await c.post('/auth/verify', { token: outbox.link('verify') })
    await c.post('/auth/verify/resend') // подтверждена — письма нет
    expect(outbox.letters).toHaveLength(2)
  })

  it('выход', async () => {
    const { client } = await setup()
    const c = client()
    await c.signup('owner@test.local')
    expect((await c.post('/auth/logout')).body).toEqual({ ok: true })
    expect((await c.get('/auth/me')).status).toBe(401)
    expect((await client().post('/auth/logout')).status).toBe(200) // гость тоже
  })

  it('неудачные входы: 10 на почту, на 11-й — 429', async () => {
    const { client } = await setup()
    await client().signup('owner@test.local')
    const codes: number[] = []
    let last: { detail: string } | undefined
    for (let i = 0; i < 11; i++) {
      const res = await client().post('/auth/login', { email: 'owner@test.local', password: `wrong${i}xx` })
      codes.push(res.status)
      last = res.body
    }
    expect(codes).toEqual([...Array<number>(10).fill(401), 429])
    expect(last?.detail).toMatch(/^слишком много попыток — попробуйте через \d+ мин$/)
  })

  it('параллельные неверные входы не превышают порог: по почте — 10, по адресу — 50', async () => {
    const { client } = await setup()
    await client().signup('owner@test.local')
    const byEmail = await Promise.all([...Array<unknown>(30)].map((_, i) =>
      client().post('/auth/login', { email: 'owner@test.local', password: `wrong${i}xx` })))
    expect(byEmail.filter(r => r.status === 401)).toHaveLength(10)
    expect(byEmail.filter(r => r.status === 429)).toHaveLength(20)

    // разные почты с одного адреса: лимит адреса — 50
    const byIp = await Promise.all([...Array<unknown>(70)].map((_, i) =>
      client().post('/auth/login', { email: `nobody${i}@test.local`, password: 'wrongwrong' })))
    expect(byIp.filter(r => r.status === 401).length).toBe(40) // 10 уже записаны на этот адрес первой пачкой
    expect(byIp.filter(r => r.status === 429).length).toBe(30)
  })

  it('параллельные удачные входы резерв возвращают: лимит не тратится', async () => {
    const { client } = await setup()
    await client().signup('owner@test.local')
    for (let round = 0; round < 3; round++) {
      const ok = await Promise.all([...Array<unknown>(8)].map(() =>
        client().post('/auth/login', { email: 'owner@test.local', password: 'password123' })))
      expect(ok.every(r => r.status === 200)).toBe(true) // 24 удачных входа — а лимит 10, он не тратится
    }
    for (let i = 0; i < 10; i++) expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'wrongwrong' })).status).toBe(401)
    expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'wrongwrong' })).status).toBe(429)
  })

  it('удачные входы лимит не тратят', async () => {
    const { client } = await setup()
    await client().signup('owner@test.local')
    for (let i = 0; i < 12; i++) {
      expect((await client().post('/auth/login', { email: 'owner@test.local', password: 'password123' })).status).toBe(200)
    }
  })

  it('чужой сайт: изменяющий запрос с чужим Origin — 403, с этого ПК — можно', async () => {
    const { client } = await setup()
    const c = client()
    await c.signup('owner@test.local')
    expect((await c.post('/auth/logout', undefined, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await c.post('/auth/logout', undefined, { origin: 'http://localhost:3001' })).status).toBe(200)
  })

  it('чужой сайт: создать рецепт с чужим Origin — 403 и ничего не записано', async () => {
    const { client } = await setup()
    const c = client()
    await c.signup('owner@test.local')
    const refused = await c.post('/recipes', shortRecipe, { origin: 'https://evil.example' })
    expect(refused.status).toBe(403)
    expect(refused.body.detail).toBe('запрос с чужого сайта')
    expect((await c.get('/recipes?mine=true')).body).toEqual([])
    expect((await c.post('/recipes', shortRecipe, { origin: 'http://localhost:3001' })).status).toBe(200) // dev-сервер на этом ПК
  })

  it('секреты в базе — хэшами', async () => {
    const { client } = await setup()
    await client().signup('owner@test.local', 'password123')
    const [user] = await db().select().from(users)
    expect(user?.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$/)
    expect(user?.passwordHash).not.toContain('password123')
    const [session] = await db().select().from(sessions)
    expect(session?.tokenHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('длина — в знаках, как len() у Python: пароль из 65 эмодзи (130 единиц UTF-16) проходит везде', async () => {
    const { app, client, outbox } = await setup()
    const password = '🍺'.repeat(65)
    expect((await client().signup('emoji@test.local', password)).status).toBe(200)
    expect((await client().post('/auth/login', { email: 'emoji@test.local', password })).status).toBe(200)
    await client().post('/auth/forgot', { email: 'emoji@test.local' })
    expect((await client().post('/auth/reset', { token: outbox.link('reset'), password })).status).toBe(200)
    expect((await client().post('/auth/login', { email: 'emoji@test.local', password: '🍺'.repeat(129) })).status).toBe(422)
    const spec = deref(app.swagger() as unknown as Record<string, unknown>) as { paths: Record<string, { post: { requestBody: { content: { 'application/json': { schema: { properties: Record<string, { maxLength?: number }> } } } } } }> }
    expect(spec.paths['/api/auth/login']?.post.requestBody.content['application/json'].schema.properties.password?.maxLength).toBe(128)
  })

  it('лимиты — в deps: у каждого приложения свои', async () => {
    const outbox = createOutbox()
    const a = await makeApp({}, db(), { mailer: outbox.mailer, limits: createAuthLimits() })
    const b = await makeApp({}, db(), { mailer: outbox.mailer, limits: createAuthLimits() })
    await createClient(a).signup('owner@test.local')
    for (let i = 0; i < 10; i++) await createClient(a).post('/auth/login', { email: 'owner@test.local', password: 'wrongwrong' })
    expect((await createClient(a).post('/auth/login', { email: 'owner@test.local', password: 'password123' })).status).toBe(429)
    expect((await createClient(b).post('/auth/login', { email: 'owner@test.local', password: 'password123' })).status).toBe(200)
  })
})

describe('без базы', () => {
  it('закрытое без cookie — 401 и без обращения к базе', async () => {
    const app = await makeApp()
    expect((await createClient(app).get('/auth/me')).status).toBe(401)
    expect((await createClient(app).get('/health')).status).toBe(200)
  })
})
