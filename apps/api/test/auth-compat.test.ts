// Совместимость со старым сервисом (план, раздел 6): хэши паролей и токены, выданные Python, принимаются без сброса.
// Пароль и хэши — из дампа test/fixtures/legacy.sql (пользователей создал код старого сервиса; дамп закреплён, его
// генератор ушёл вместе с сервисом — история в git); сырой токен сессии в дампе не хранится (только SHA-256), поэтому вектор
// «токен → хэш» и хэш пароля с кириллицей получены самим Python (secrets.token_urlsafe, hashlib.scrypt).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { hashPassword, verifyPassword } from '../src/auth/passwords'
import { hashToken, newToken } from '../src/auth/tokens'
import { sessions, users } from '../src/db/schema'
import { describeDb, useTestDb } from './db'
import { createClient, makeApp } from './helpers'

const dump = readFileSync(fileURLToPath(new URL('fixtures/legacy.sql', import.meta.url)), 'utf8')
const FIXTURE_PASSWORD = 'fixture-password-1'
const fixtureHash = (email: string) => {
  const row = dump.split('\n').find(line => line.startsWith('INSERT INTO public.users ') && line.includes(`'${email}'`))
  const hash = /'(scrypt\$[^']+)'/.exec(row ?? '')?.[1]
  if (!hash) throw new Error(`в дампе нет хэша пароля ${email}`)
  return hash
}

const PY_TOKEN = 'AZT-6FAUwSzi9AOI3zi0yaFJgKycGyJhE2DIs1XgWao'
const PY_TOKEN_HASH = '8632122b52c53aa16c2541327373ff5415ba95f007c9b3c0b9a65884459b7e1c'
const PY_UNICODE_HASH = 'scrypt$16384$8$1$wRtJHEnQWwyyMqOQ9cCqOw$CCA1tA1J5WhyoOiYLr54fZhl-OOh7DvSpM0j73Jlq9g'

describe('хэши и токены Python', () => {
  it.each(['admin@fixture.test', 'reader@fixture.test', 'unverified@fixture.test'])('пароль %s из дампа принимается', async (email) => {
    const stored = fixtureHash(email)
    expect(await verifyPassword(FIXTURE_PASSWORD, stored)).toBe(true)
    expect(await verifyPassword(`${FIXTURE_PASSWORD}x`, stored)).toBe(false)
  })

  it('пароль с кириллицей, хэшированный Python, принимается', async () => {
    expect(await verifyPassword('пароль-тест1', PY_UNICODE_HASH)).toBe(true)
    expect(await verifyPassword('пароль-тест2', PY_UNICODE_HASH)).toBe(false)
  })

  it('SHA-256 токена совпадает с Python; новые токены — того же вида', () => {
    expect(hashToken(PY_TOKEN)).toBe(PY_TOKEN_HASH)
    expect(newToken()).toMatch(/^[\w-]{43}$/)
  })

  it('наш хэш в том же формате, что у Python', async () => {
    const mine = await hashPassword('пароль-тест1')
    expect(mine.split('$').slice(0, 4).join('$')).toBe(PY_UNICODE_HASH.split('$').slice(0, 4).join('$'))
    expect(mine.split('$')[4]).toHaveLength(22) // соль 16 байт, base64url без «=»
  })
})

describeDb('вход старыми данными', () => {
  const db = useTestDb()

  it('пароль из дампа — вход; сессия, выданная Python, — действующая', async () => {
    const app = await makeApp({}, db())
    const id = '69b58f03-077f-424d-931d-9d1dfdb2d486'
    await db().insert(users).values({
      id, email: 'admin@fixture.test', name: 'Хмелевар', nameKey: 'хмелевар', role: 'admin',
      passwordHash: fixtureHash('admin@fixture.test'), emailVerifiedAt: new Date(),
    })
    await db().insert(sessions).values({
      userId: id, tokenHash: PY_TOKEN_HASH, userAgent: 'Python-urllib/3.13', expiresAt: new Date(Date.now() + 86_400_000),
    })
    const login = await createClient(app).post('/auth/login', { email: 'admin@fixture.test', password: FIXTURE_PASSWORD })
    expect(login.status).toBe(200)
    expect(login.body).toMatchObject({ id, role: 'admin', emailVerified: true })

    const res = await app.inject({ url: '/api/auth/me', headers: { cookie: `hoplab_session=${PY_TOKEN}` } })
    expect(res.statusCode).toBe(200)
    expect(res.json().email).toBe('admin@fixture.test')
    // выход удаляет и такую сессию
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: `hoplab_session=${PY_TOKEN}` } })
    expect(await db().select().from(sessions).where(eq(sessions.tokenHash, PY_TOKEN_HASH))).toHaveLength(0)
  })
})
