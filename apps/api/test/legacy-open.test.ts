// Всё перенесённое из старой базы открывается: каждый пользователь дампа (test/fixtures/legacy.sql) видит свои партии —
// список, страница, температура, — рецепты и оборудование без 500. У партий старого сервиса бывают события вне
// нынешнего словаря (start), программы без мощности и планы без условий этапов — ответ их принимает.
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { hashToken } from '../src/auth/tokens'
import { connectLegacy, importLegacy } from '../src/db/legacy'
import { sessions } from '../src/db/schema'
import { databaseName, describeDb, dropDatabase, ensureDatabase, resetSchema, testDatabaseUrl, useTestDb, withDatabase } from './db'
import { makeApp } from './helpers'

const DUMP = readFileSync(new URL('./fixtures/legacy.sql', import.meta.url), 'utf8')

describeDb('перенесённые данные открываются', () => {
  const db = useTestDb()
  const target = testDatabaseUrl() ?? 'postgresql://hoplab@127.0.0.1:1/none_test'
  const legacyUrl = withDatabase(target, `${databaseName(target).replace(/_test$/, '')}_legacyopen_test`)

  beforeAll(async () => {
    await ensureDatabase(legacyUrl)
    await resetSchema(legacyUrl)
    const loader = new pg.Client({ connectionString: legacyUrl })
    await loader.connect()
    try {
      await loader.query(DUMP)
    } finally {
      await loader.end()
    }
  })
  afterAll(async () => {
    await dropDatabase(legacyUrl)
  })

  it('партии, рецепты и оборудование каждого пользователя — 200', async () => {
    const source = await connectLegacy(legacyUrl)
    try {
      await importLegacy(db(), source, {})
    } finally {
      await source.close()
    }
    const app = await makeApp({}, db())
    const users = (await db().$client.query<{ id: string }>('select id from users order by id')).rows
    const brewsOf = async (uid: string) => (await db().$client.query<{ id: string }>('select id from brews where user_id = $1', [uid])).rows
    let opened = 0
    for (const { id } of users) {
      const token = `legacy-open-${id}`
      await db().insert(sessions).values({ userId: id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 86_400_000) })
      const get = async (url: string) => {
        const res = await app.inject({ url: `/api${url}`, headers: { cookie: `hoplab_session=${token}` } })
        expect(res.statusCode, `${url}: ${res.body.slice(0, 300)}`).toBe(200)
        return res.json()
      }
      const list = await get('/brews')
      expect(list.map((b: { id: string }) => b.id).toSorted()).toEqual((await brewsOf(id)).map(b => b.id).toSorted())
      for (const b of list) {
        await get(`/brews/${b.id}`)
        await get(`/brews/${b.id}/readings`)
        opened += 1
      }
      for (const r of await get('/recipes?mine=true')) await get(`/recipes/${r.id}`)
      await get('/equipment')
    }
    expect(opened).toBeGreaterThan(0)
    // партия с событием start из старого словаря — открылась, событие в ответе как есть
    const withStart = (await db().$client.query<{ brew_id: string; user_id: string }>(
      'select e.brew_id, b.user_id from events e join brews b on b.id = e.brew_id where e.kind = \'start\' limit 1')).rows[0]
    expect(withStart, 'в дампе есть событие start у партии').toBeDefined()
    const res = await app.inject({ url: `/api/brews/${withStart!.brew_id}`, headers: { cookie: `hoplab_session=legacy-open-${withStart!.user_id}` } })
    expect(res.json().events.map((e: { kind: string }) => e.kind)).toContain('start')
  })
})
