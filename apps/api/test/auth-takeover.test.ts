// Данные до входа (учётка без почты — владелец установки «у себя на ПК») переходят учётке только при подтверждении
// почты, в той же транзакции: ссылкой из письма или новым паролем по ссылке. Что переезжает, что остаётся и как
// это уживается с отзывом пароля и входов при подтверждении почты администратора из чужого браузера.
import { randomUUID } from 'node:crypto'
import { eq, getTableName, is } from 'drizzle-orm'
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { USER_REFS } from '../src/auth/queries'
import * as schema from '../src/db/schema'
import { equipment, favorites, recipeVotes, recipes, sessions, userAvatars, users } from '../src/db/schema'
import { describeDb, useTestDb } from './db'
import { createClient, createOutbox, makeApp } from './helpers'

it('USER_REFS — все ссылки на пользователя из схемы', () => {
  const refs = (Object.values(schema) as unknown[]).filter(t => is(t, PgTable)).flatMap(table =>
    getTableConfig(table).foreignKeys.map(fk => fk.reference())
      .filter(ref => getTableName(ref.foreignTable) === 'users')
      .flatMap(ref => ref.columns.map(c => `${getTableName(table)}.${c.name}`)))
  expect(USER_REFS.map(([table, column]) => `${getTableName(table)}.${column.name}`).toSorted()).toEqual(refs.toSorted())
})

describeDb('данные до входа', () => {
  const db = useTestDb()

  async function setup(env: Record<string, string> = {}) {
    const outbox = createOutbox()
    const app = await makeApp(env, db(), { mailer: outbox.mailer })
    return { app, outbox, client: () => createClient(app) }
  }

  /** Владелец данных до входа с одним личным рецептом → id и рецепта. */
  async function legacyOwner() {
    const id = randomUUID()
    await db().insert(users).values({ id, name: 'Владелец' })
    const [recipe] = await db().insert(recipes).values({ userId: id, name: 'Старый рецепт', doc: { name: 'Старый рецепт' } }).returning()
    return { id, rid: recipe!.id }
  }

  it('переезжает всё, что учётка завела до подтверждения; совпадения решаются в пользу владельца данных', async () => {
    const { client, outbox } = await setup()
    const legacy = await legacyOwner()
    const c = client()
    const me = (await c.signup('owner@test.local', 'password123', 'Новый_ник')).body
    const other = randomUUID()
    await db().insert(users).values({ id: other, email: 'other@test.local', emailVerifiedAt: new Date() })
    const [shared] = await db().insert(recipes).values({ userId: other, name: 'Чужой', doc: { name: 'Чужой' }, visibility: 'public' }).returning()
    await db().update(recipes).set({ visibility: 'public' }).where(eq(recipes.id, legacy.rid))
    await db().insert(favorites).values({ userId: legacy.id, recipeId: shared!.id })
    await db().insert(equipment).values({ userId: legacy.id, name: 'Котёл', kind: 'kettle', main: true })
    await db().insert(userAvatars).values({ userId: legacy.id, data: Buffer.from('старый') })
    await db().update(users).set({ avatarVersion: 3 }).where(eq(users.id, legacy.id))

    // до подтверждения учётка успела завести своё — в том числе то, что совпадает с данными до входа
    await db().insert(recipes).values({ userId: me.id, name: 'Новый рецепт', doc: { name: 'Новый рецепт' } })
    await db().insert(favorites).values([{ userId: me.id, recipeId: shared!.id }, { userId: me.id, recipeId: legacy.rid }])
    await db().insert(recipeVotes).values({ userId: me.id, recipeId: legacy.rid, value: 1 }) // станет голосом за своё
    await db().insert(equipment).values({ userId: me.id, name: 'Кастрюля', kind: 'pot', main: true })
    await db().insert(userAvatars).values({ userId: me.id, data: Buffer.from('новый') })
    await db().update(users).set({ avatarVersion: 1 }).where(eq(users.id, me.id))

    const res = await c.post('/auth/verify', { token: outbox.link('verify') })
    expect(res.body).toMatchObject({ id: legacy.id, name: 'Новый_ник', email: 'owner@test.local', role: 'admin' })
    expect(await db().select().from(users).where(eq(users.id, me.id))).toEqual([])
    expect((await db().select().from(recipes).where(eq(recipes.userId, legacy.id))).map(r => r.name).toSorted())
      .toEqual(['Новый рецепт', 'Старый рецепт'])
    expect((await db().select().from(favorites).where(eq(favorites.userId, legacy.id))).map(f => f.recipeId).toSorted())
      .toEqual([legacy.rid, shared!.id].toSorted())
    expect(await db().select().from(recipeVotes)).toEqual([])
    expect((await db().select().from(equipment).where(eq(equipment.userId, legacy.id))).map(e => [e.name, e.main]).toSorted())
      .toEqual([['Кастрюля', false], ['Котёл', true]])
    expect((await db().select().from(userAvatars).where(eq(userAvatars.userId, legacy.id)))[0]?.data.toString()).toBe('новый')
    const [row] = await db().select().from(users).where(eq(users.id, legacy.id))
    expect(row?.avatarVersion).toBe(5) // больше обоих прежних адресов
    expect(row?.nameKey).toBe('новый_ник')
    expect((await c.get('/auth/me')).body.id).toBe(legacy.id)
  })

  it('без своего ника остаётся ник владельца данных', async () => {
    const { client, outbox } = await setup()
    const legacy = await legacyOwner()
    const c = client()
    await c.signup('owner@test.local')
    expect((await c.post('/auth/verify', { token: outbox.link('verify') })).body).toMatchObject({ id: legacy.id, name: 'Владелец' })
  })

  it('ADMIN_EMAILS: чужой зарегистрировался на адрес — данных не видит; владелец подтвердил из письма — данные его, чужой без входа', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'boss@test.local', APP_URL: 'https://brew.example' })
    const legacy = await legacyOwner()
    const stranger = client()
    const theirs = (await stranger.signup('boss@test.local', 'strangerpass1')).body
    expect(theirs.id).not.toBe(legacy.id)
    expect((await stranger.get('/recipes')).body).toEqual([])
    expect((await stranger.get(`/recipes/${legacy.rid}`)).status).toBe(404)

    const owner = client()                                   // владелец ящика открыл ссылку у себя, без входа
    const res = await owner.post('/auth/verify', { token: outbox.link('verify') })
    expect(res.body).toMatchObject({ id: legacy.id, email: 'boss@test.local', role: 'admin', passwordReset: true })
    expect((await stranger.get('/auth/me')).status).toBe(401)
    expect((await stranger.get(`/recipes/${legacy.rid}`)).status).toBe(404)
    expect(await db().select().from(sessions)).toHaveLength(0)
    expect((await client().post('/auth/login', { email: 'boss@test.local', password: 'strangerpass1' })).status).toBe(401)
    await owner.post('/auth/forgot', { email: 'boss@test.local' })
    const reset = await owner.post('/auth/reset', { token: outbox.link('reset'), password: 'ownerpass123' })
    expect(reset.body).toMatchObject({ id: legacy.id, role: 'admin' })
    expect((await owner.get(`/recipes/${legacy.rid}`)).body.name).toBe('Старый рецепт')
  })

  it('новый пароль по ссылке тоже подтверждает почту — данные переходят и так', async () => {
    const { client, outbox } = await setup()
    const legacy = await legacyOwner()
    const c = client()
    await c.signup('owner@test.local')
    await c.post('/auth/forgot', { email: 'owner@test.local' })
    const reset = await c.post('/auth/reset', { token: outbox.link('reset'), password: 'newpassword1' })
    expect(reset.body).toMatchObject({ id: legacy.id, role: 'admin', emailVerified: true })
    expect((await c.get('/recipes')).body.map((r: { name: string }) => r.name)).toEqual(['Старый рецепт'])
    // ссылка подтверждения после этого уже ничего не меняет
    expect((await c.post('/auth/verify', { token: outbox.link('verify') })).body.id).toBe(legacy.id)
    expect(await db().select().from(users)).toHaveLength(1)
  })

  it('администратор с подтверждённой почтой уже есть — данные до входа не переходят никому', async () => {
    const { client, outbox } = await setup({ ADMIN_EMAILS: 'boss@test.local,second@test.local' })
    const legacy = await legacyOwner()
    await db().insert(users).values({ email: 'boss@test.local', role: 'admin', emailVerifiedAt: new Date() })
    const c = client()
    const me = (await c.signup('second@test.local')).body
    expect((await c.post('/auth/verify', { token: outbox.link('verify') })).body).toMatchObject({ id: me.id, role: 'admin' })
    expect(await db().select().from(users).where(eq(users.id, legacy.id))).toMatchObject([{ email: null }])
  })

  it('учёток без почты две — непонятно, чьи данные: не переходят', async () => {
    const { client, outbox } = await setup()
    const legacy = await legacyOwner()
    await db().insert(users).values({ name: 'Ещё один' })
    const c = client()
    const me = (await c.signup('owner@test.local')).body
    expect((await c.post('/auth/verify', { token: outbox.link('verify') })).body.id).toBe(me.id)
    expect(await db().select().from(recipes).where(eq(recipes.userId, legacy.id))).toHaveLength(1)
  })

  it('переход — в транзакции подтверждения: сбой посреди переезда — ничего не изменилось, ссылка живая', async () => {
    const { client, outbox } = await setup()
    const legacy = await legacyOwner()
    const c = client()
    const me = (await c.signup('owner@test.local')).body
    await db().insert(recipes).values({ userId: me.id, name: 'Новый рецепт', doc: { name: 'Новый рецепт' } })
    const pool = db().$client
    await pool.query('create or replace function fail_update() returns trigger language plpgsql as $$ begin raise exception \'boom\'; end $$')
    await pool.query('create trigger fail_update before update on recipes for each row execute function fail_update()')
    try {
      expect((await c.post('/auth/verify', { token: outbox.link('verify') })).status).toBe(500)
    } finally {
      await pool.query('drop trigger if exists fail_update on recipes')
    }
    expect(await db().select().from(users).where(eq(users.id, legacy.id))).toMatchObject([{ email: null }])
    expect(await db().select().from(users).where(eq(users.id, me.id))).toMatchObject([{ email: 'owner@test.local', emailVerifiedAt: null }])
    expect((await c.get('/recipes')).body.map((r: { name: string }) => r.name)).toEqual(['Новый рецепт'])
    expect((await c.post('/auth/verify', { token: outbox.link('verify') })).body.id).toBe(legacy.id)
    expect((await c.get('/recipes?mine=true')).body).toHaveLength(2)
  })
})
