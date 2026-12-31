// Профиль: ник при регистрации и его правила, смена ника, аватар, страница пивовара; почта не видна никому, кроме самого
// пользователя и администратора (service/tests/test_profile.py).
import { eq, sql } from 'drizzle-orm'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { AVATAR_MAX_BYTES, AVATAR_SIDE } from '../src/auth/avatar'
import { checkNick, nickKey } from '../src/auth/nick'
import { Invalid } from '../src/errors'
import { recipes, sessions } from '../src/db/schema'
import { describeDb, useTestDb } from './db'
import { createClient, createOutbox, makeApp } from './helpers'
import { shortRecipe } from './recipe'
import type { Client } from './helpers'

const png = (width = 800, height = 500) =>
  sharp({ create: { width, height, channels: 3, background: { r: 90, g: 140, b: 40 } } }).png().toBuffer()

const putAvatar = (client: Client, data: Buffer, type = 'image/png') => client.put('/auth/me/avatar', data, { 'content-type': type })

describe('правила ника', () => {
  it.each(['Пивовар_Иван', 'ivan-brews', 'Hop42', 'ёжик'])('%s — подходит', (nick) => {
    expect(checkNick(`  ${nick} `)).toBe(nick)
  })

  it.each(['ab', 'a'.repeat(25), 'Иван Петров', '_ivan', 'Ivаn', 'admin', 'Админ', 'ivan@mail'])('%s — не подходит', (nick) => {
    expect(() => checkNick(nick)).toThrow(Invalid)
  })

  it('ключ не различает регистр и «е/ё»', () => {
    expect(nickKey('Ёжик')).toBe('ежик')
    expect(nickKey('ежик')).toBe('ежик')
  })
})

describeDb('профиль', () => {
  const db = useTestDb()

  async function setup() {
    const outbox = createOutbox()
    const app = await makeApp({}, db(), { mailer: outbox.mailer })
    return { app, outbox, client: () => createClient(app) }
  }

  it('ник при регистрации необязателен, но свободен', async () => {
    const { client } = await setup()
    const [a, b, c] = [client(), client(), client()]
    const first = await a.signup('a@test.local', 'password123', 'Пивовар_Иван')
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ name: 'Пивовар_Иван', avatar: null })
    expect((await b.signup('b@test.local', 'password123', 'пивовар_иван')).status).toBe(400) // занят без учёта регистра
    expect((await b.signup('b@test.local', 'password123', 'x')).status).toBe(400) // не по правилам
    expect((await b.signup('b@test.local', 'password123', 'Brewer_B')).status).toBe(200)
    const nameless = await c.post('/auth/register', { email: 'c@test.local', password: 'password123' })
    expect(nameless.status).toBe(200)
    expect(nameless.body.name).toBeNull() // без ника — можно
  })

  it('пустой ник из пробелов — как без ника', async () => {
    const { client } = await setup()
    const res = await client().post('/auth/register', { email: 'no.nick@test.local', password: 'password123', name: '  ' })
    expect(res.status).toBe(200)
    expect(res.body.name).toBeNull()
  })

  it('смена ника', async () => {
    const { client } = await setup()
    const [a, b] = [client(), client()]
    await a.signup('a@test.local', 'password123', 'first')
    await b.signup('b@test.local', 'password123', 'second')
    expect((await a.patch('/auth/me', { name: 'Second' })).status).toBe(400) // занят
    const changed = await a.patch('/auth/me', { name: 'Новый_ник' })
    expect(changed.status).toBe(200)
    expect(changed.body.name).toBe('Новый_ник')
    expect((await a.get('/auth/me')).body.name).toBe('Новый_ник')
    expect((await a.patch('/auth/me', { name: 'новый_НИК' })).status).toBe(200) // свой — можно сменить регистр
    expect((await client().patch('/auth/me', { name: 'guest' })).status).toBe(401)
  })

  it('одновременная смена на один ник: один выигрывает, остальные — 400 с русским текстом, не 500', async () => {
    const { client } = await setup()
    const people = [...Array<unknown>(8)].map(() => client())
    for (const [i, person] of people.entries()) await person.signup(`p${i}@test.local`, 'password123', `Brewer${i}`)
    const results = await Promise.all(people.map(person => person.patch('/auth/me', { name: 'Общий_ник' })))
    expect(results.map(r => r.status).toSorted()).toEqual([200, ...Array<number>(7).fill(400)])
    for (const res of results.filter(r => r.status === 400)) expect(res.body.detail).toBe('этот ник занят — придумайте другой')
  })

  it('аватар: квадрат 256 px JPEG, виден гостю, у нового — новый адрес', async () => {
    const { client } = await setup()
    const a = client()
    await a.signup('a@test.local', 'password123', 'with_avatar')
    expect((await putAvatar(a, Buffer.from('not an image'))).status).toBe(415)
    const set = await putAvatar(a, await png())
    expect(set.status).toBe(200)
    const me = set.body
    expect(me.avatar).toMatch(new RegExp(`^/api/avatars/${me.id}\\?v=`))

    const shown = await client().get(me.avatar.replace('/api', ''))
    expect(shown.status).toBe(200) // видно и гостю
    expect(shown.headers['content-type']).toBe('image/jpeg')
    expect(shown.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(shown.headers['x-content-type-options']).toBe('nosniff')
    const meta = await sharp(shown.raw).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', AVATAR_SIDE, AVATAR_SIDE])

    const second = (await putAvatar(a, await png(300, 900))).body
    expect(second.avatar).not.toBe(me.avatar) // новый — новый адрес, мимо кеша
    const removed = await a.delete('/auth/me/avatar')
    expect(removed.body.avatar).toBeNull()
    expect((await client().get(`/avatars/${me.id}`)).status).toBe(404)
    expect((await client().get('/avatars/not-an-id')).body.detail).toBe('аватара нет')
  })

  it('публичный аватар не читает сессию: ни продления, ни Set-Cookie, даже если сессии пора продлиться', async () => {
    const { client } = await setup()
    const a = client()
    const me = (await a.signup('a@test.local')).body
    await putAvatar(a, await png())
    await db().execute(sql`update sessions set last_seen_at = now() - interval '2 hours', expires_at = now() + interval '1 day'`)
    const [before] = await db().select().from(sessions)
    const shown = await a.get(`/avatars/${me.id}`) // с cookie вошедшего
    expect(shown.status).toBe(200)
    expect(shown.headers['set-cookie']).toBeUndefined()
    const [after] = await db().select().from(sessions)
    expect(after?.lastSeenAt).toEqual(before?.lastSeenAt)
    expect(after?.expiresAt).toEqual(before?.expiresAt)
    expect(String((await a.get('/auth/me')).headers['set-cookie'])).toContain('hoplab_session=') // обычный маршрут продлевает
  })

  it('аватар: тип — по сигнатуре, а не по Content-Type; без входа — 401', async () => {
    const { client } = await setup()
    const a = client()
    expect((await putAvatar(client(), await png())).status).toBe(401)
    await a.signup('a@test.local')
    expect((await putAvatar(a, await png(), 'application/octet-stream')).status).toBe(200)
    expect((await putAvatar(a, await png(), 'text/plain')).status).toBe(200)
    const gray = await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.5 } } }).webp().toBuffer()
    expect((await putAvatar(a, gray, 'image/webp')).status).toBe(200)
  })

  it('аватар больше 5 МБ — 413 с русским текстом', async () => {
    const { client } = await setup()
    const a = client()
    await a.signup('a@test.local')
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(AVATAR_MAX_BYTES + 1)])
    const res = await putAvatar(a, big, 'image/jpeg')
    expect(res.status).toBe(413)
    expect(res.body.detail).toBe('картинка больше 5 МБ')
  })

  it('огромная картинка: PNG на 42 Мпкс — отказ, большой JPEG берётся', async () => {
    const { client } = await setup()
    const a = client()
    await a.signup('big@test.local', 'password123', 'big_picture')
    const make = (format: 'png' | 'jpeg') =>
      sharp({ create: { width: 7000, height: 6000, channels: 3, background: '#000' } })[format]().toBuffer()
    expect((await putAvatar(a, await make('png'))).status).toBe(415)
    expect((await putAvatar(a, await make('jpeg'), 'image/jpeg')).status).toBe(200)
  }, 60_000)

  it('страница пивовара и приватность', async () => {
    const { client } = await setup()
    const [author, guest] = [client(), client()]
    const me = (await author.signup('secret.person@test.local', 'password123', 'Открытый')).body
    await db().insert(recipes).values([
      { userId: me.id, name: 'Публичный', doc: {}, visibility: 'public' },
      { userId: me.id, name: 'Личный', doc: {} },
    ])
    const page = await guest.get(`/brewers/${encodeURIComponent('открытый')}`) // ник без учёта регистра
    expect(page.status).toBe(200)
    expect(page.body).toMatchObject({ id: me.id, name: 'Открытый', recipes: 1, avatar: null })
    expect(typeof page.body.joinedAt).toBe('number')
    expect(JSON.stringify(page.body)).not.toContain('secret.person') // почты нет
    expect((await guest.get(`/brewers/${encodeURIComponent('никто')}`)).status).toBe(404)
  })

  it('пользователь без ника и «владелец до входа» страницы не имеют', async () => {
    const { client } = await setup()
    const c = client()
    await c.post('/auth/register', { email: 'x@test.local', password: 'password123' })
    expect((await client().get('/brewers/')).status).toBe(404)
  })

  it('без ника: в каталоге автор безымянный, почты нет; ник появился — виден сразу', async () => {
    const { client, outbox } = await setup()
    const [c, guest] = [client(), client()]
    await c.post('/auth/register', { email: 'no.nick@test.local', password: 'password123', name: '  ' })
    await c.post('/auth/verify', { token: outbox.link('verify') })
    const rid = (await c.post('/recipes', shortRecipe)).body.id
    await c.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const listed = (await guest.get('/recipes')).body
    expect(listed[0].author.name).toBeNull() // интерфейс: «Неизвестный пивовар»
    expect(JSON.stringify(listed)).not.toContain('no.nick')
    expect((await guest.get(`/recipes/${rid}`)).body.meta.author.name).toBeNull()
    await c.patch('/auth/me', { name: 'Появился' })
    expect((await guest.get('/recipes')).body[0].author.name).toBe('Появился')
  })

  it('рецепты пивовара: ?author= — его опубликованные, у него самого — все; почты нет нигде', async () => {
    const { client, outbox } = await setup()
    const [author, guest, other] = [client(), client(), client()]
    await author.signup('secret.person@test.local', 'password123', 'Открытый')
    await author.post('/auth/verify', { token: outbox.link('verify') })
    await other.signup('other@test.local', 'password123', 'Другой')
    const publicId = (await author.post('/recipes', { ...shortRecipe, name: 'Публичный' })).body.id
    await author.post('/recipes', { ...shortRecipe, name: 'Личный' })
    await author.put(`/recipes/${publicId}/visibility`, { visibility: 'public' })
    await other.post('/recipes', { ...shortRecipe, name: 'Чужой личный' })

    const brewer = (await guest.get(`/brewers/${encodeURIComponent('открытый')}`)).body // ник без учёта регистра
    expect(brewer).toMatchObject({ name: 'Открытый', recipes: 1, avatar: null })
    const byAuthor = `/recipes?author=${encodeURIComponent('Открытый')}`
    const names = async (c: typeof guest, url: string) => (await c.get(url)).body.map((r: { name: string }) => r.name).sort()
    expect(await names(guest, byAuthor)).toEqual(['Публичный'])
    expect(await names(author, byAuthor)).toEqual(['Личный', 'Публичный'])
    expect(await names(other, byAuthor)).toEqual(['Публичный']) // чужое личное — не видно
    expect(await names(guest, `/recipes?author=${encodeURIComponent('никто')}`)).toEqual([])
    expect(await names(guest, `/recipes?author=${encodeURIComponent('ОТКРЫТЫЙ')}`)).toEqual(['Публичный'])
    expect((await guest.get(`/recipes?author=${'я'.repeat(41)}`)).status).toBe(422)

    const listed = (await guest.get('/recipes')).body
    expect(listed.find((r: { name: string }) => r.name === 'Публичный').author).toEqual({ id: brewer.id, name: 'Открытый', avatar: null })
    const detail = (await guest.get(`/recipes/${publicId}`)).body
    for (const shown of [brewer, listed, detail]) expect(JSON.stringify(shown)).not.toContain('secret.person') // почты нет
  })

  it('аватар автора — в каталоге и на странице рецепта: адрес с версией', async () => {
    const { client } = await setup()
    const [author, guest] = [client(), client()]
    const me = (await author.signup('a@test.local', 'password123', 'with_avatar')).body
    const avatar = (await putAvatar(author, await png())).body.avatar
    expect(avatar).toMatch(new RegExp(`^/api/avatars/${me.id}\\?v=`))
    await author.post('/auth/verify/resend')
    const rid = (await author.post('/recipes', shortRecipe)).body.id
    await db().update(recipes).set({ visibility: 'public' }).where(eq(recipes.id, rid))
    expect((await guest.get('/recipes')).body[0].author).toEqual({ id: me.id, name: 'with_avatar', avatar })
    expect((await guest.get(`/recipes/${rid}`)).body.meta.author.avatar).toBe(avatar)
  })
})
