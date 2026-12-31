// Раздел рецептов под нагрузкой и во вражеской среде: права и запись не расходятся (рецепт успели сделать личным или
// удалить), голоса считаются по очереди, фото не переносят лишнего и не раздувают память, тело рецепта не режется на 1 МиБ.
import { EventEmitter } from 'node:events'
import { and, eq } from 'drizzle-orm'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { Unsupported } from '../src/errors'
import { createImageGate, decodeCost, preparePhoto } from '../src/photos'
import { acceptRawBody } from '../src/raw-body'
import { getVisibleRecipe, recipeForBrew } from '../src/recipes'
import { recipePhotos, recipeVotes, recipes, users } from '../src/db/schema'
import type { Db, Tx } from '../src/db'
import { describeDb, useTestDb } from './db'
import { people, picture, shortRecipe, upload } from './recipe'
import type { Client } from './helpers'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Есть ли в базе запрос, ждущий замка. */
async function someoneWaits(db: Db) {
  const { rows } = await db.$client.query('select 1 from pg_locks where not granted')
  return rows.length > 0
}

/**
 * Запрос встречается с чужой записью: строка рецепта заблокирована, запрос уходит и (если он берёт замок) встаёт в
 * очередь, а потом блокирующая сторона вносит изменение (change) и фиксирует его. Без замка запрос завершился бы по
 * устаревшей проверке прав — до change.
 */
async function race<T>(db: Db, rid: string, change: (tx: Tx) => Promise<void>, send: () => Promise<T>): Promise<T> {
  let release = () => {}
  const mayGo = new Promise<void>((resolve) => { release = resolve })
  let ready = () => {}
  const locked = new Promise<void>((resolve) => { ready = resolve })
  const holder = db.transaction(async (tx) => {
    await tx.select({ id: recipes.id }).from(recipes).where(eq(recipes.id, rid)).for('update')
    ready()
    await mayGo
    await change(tx)
  })
  await locked
  const pending = send()
  const settled = pending.then(() => true, () => true)
  for (let i = 0; i < 100 && !(await someoneWaits(db)); i++) {
    if (await Promise.race([settled, delay(20).then(() => false)])) break
  }
  release()
  await holder
  return pending
}

const makePrivate = (rid: string) => async (tx: Tx) => {
  await tx.update(recipes).set({ visibility: 'private' }).where(eq(recipes.id, rid))
}
const dropRecipe = (rid: string) => async (tx: Tx) => {
  await tx.delete(recipes).where(eq(recipes.id, rid))
}

describeDb('права и запись: рецепт изменился между проверкой и записью', () => {
  const db = useTestDb()

  /** admin — owner (администратор), author — второй, с подтверждённой почтой; рецепт автора опубликован. */
  async function setup() {
    const env = await people(db())
    await env.verify(env.second)
    const rid = (await env.second.post('/recipes', shortRecipe)).body.id as string
    await env.second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    return { ...env, admin: env.owner, author: env.second, rid }
  }
  const exists = async (rid: string) => (await db().select({ id: recipes.id }).from(recipes).where(eq(recipes.id, rid))).length === 1

  it('администратор не удаляет рецепт, который автор успел сделать личным: 404, рецепт на месте', async () => {
    const { admin, rid } = await setup()
    const res = await race(db(), rid, makePrivate(rid), () => admin.delete(`/recipes/${rid}`))
    expect(res.status).toBe(404)
    expect(await exists(rid)).toBe(true)
  })

  it('администратор не удаляет фото рецепта, ставшего личным: 404, фото на месте', async () => {
    const { admin, author, rid } = await setup()
    const pid = (await upload(author, rid, await picture(60, 40))).body.id as string
    const res = await race(db(), rid, makePrivate(rid), () => admin.delete(`/photos/${pid}`))
    expect(res.status).toBe(404)
    expect(await db().select().from(recipePhotos).where(eq(recipePhotos.id, pid))).toHaveLength(1)
  })

  it('исчезнувший посреди запроса рецепт — 404 для сохранения, видимости, избранного, голоса и фото', async () => {
    const { admin, author, rid } = await setup()
    const image = await picture(60, 40)
    const sends: [string, (rid: string) => Promise<{ status: number }>][] = [
      ['сохранить', id => author.put(`/recipes/${id}`, shortRecipe)],
      ['видимость', id => author.put(`/recipes/${id}/visibility`, { visibility: 'private' })],
      ['избранное', id => admin.put(`/recipes/${id}/favorite`)],
      ['из избранного', id => admin.delete(`/recipes/${id}/favorite`)],
      ['голос', id => admin.put(`/recipes/${id}/vote`, { value: 1 })],
      ['фото', id => upload(author, id, image)],
      ['удалить', id => author.delete(`/recipes/${id}`)],
    ]
    for (const [name, send] of sends) {
      const fresh = (await author.post('/recipes', shortRecipe)).body.id as string
      await author.put(`/recipes/${fresh}/visibility`, { visibility: 'public' })
      const res = await race(db(), fresh, dropRecipe(fresh), () => send(fresh))
      expect(res.status, name).toBe(404)
    }
    expect(await exists(rid)).toBe(true)
  })

  it('публикация не затирает publishedAt, выставленный параллельным запросом', async () => {
    const { author } = await setup()
    const rid = (await author.post('/recipes', shortRecipe)).body.id as string
    const before = new Date('2020-05-05T05:05:05Z')
    const res = await race(
      db(), rid,
      async (tx) => { await tx.update(recipes).set({ visibility: 'public', publishedAt: before }).where(eq(recipes.id, rid)) },
      () => author.put(`/recipes/${rid}/visibility`, { visibility: 'public' }),
    )
    expect(res.status).toBe(200)
    const [row] = await db().select({ at: recipes.publishedAt }).from(recipes).where(eq(recipes.id, rid))
    expect(row?.at?.toISOString()).toBe(before.toISOString())
  })

  it('одновременные голоса: у каждого свой счётчик, последний видит всех', async () => {
    const { rid, client } = await setup()
    const voters: Client[] = []
    for (let i = 0; i < 5; i++) {
      const voter = client()
      await voter.signup(`voter${i}@test.local`, 'password123', `voter${i}`)
      voters.push(voter)
    }
    const answers = await Promise.all(voters.map(voter => voter.put(`/recipes/${rid}/vote`, { value: 1 })))
    expect(answers.every(a => a.status === 200)).toBe(true)
    expect(answers.map(a => a.body.likes).sort()).toEqual([1, 2, 3, 4, 5])
    expect(await db().select().from(recipeVotes).where(and(eq(recipeVotes.recipeId, rid)))).toHaveLength(5)
  })
})

describeDb('чтение рецепта для других разделов — внутри их транзакции', () => {
  const db = useTestDb()

  it('getVisibleRecipe и recipeForBrew видят то, что записано в транзакции вызывающего и ещё не зафиксировано', async () => {
    const { owner } = await people(db())
    const [user] = await db().select().from(users).where(eq(users.email, 'owner@test.local'))
    if (!user) throw new Error('нет пользователя')
    const viewer = { ...user, hasAvatar: false }
    const seen = await db().transaction(async (tx) => {
      const [row] = await tx.insert(recipes).values({ userId: user.id, name: 'В транзакции', doc: { name: 'В транзакции' } }).returning({ id: recipes.id })
      const rid = row?.id ?? ''
      return { rid, found: await getVisibleRecipe({ db: tx }, viewer, rid), brew: await recipeForBrew({ db: tx }, viewer, rid) }
    })
    expect(seen.found).toMatchObject({ id: seen.rid, name: 'В транзакции', visibility: 'private' })
    expect(seen.brew).toMatchObject({ id: seen.rid, name: 'В транзакции' })
    expect((await owner.get(`/recipes/${seen.rid}`)).status).toBe(200)
  })
})

describeDb('фото: права до разбора картинки, байты только нужные', () => {
  const db = useTestDb()

  it('чужому и гостю, и когда фото уже 12 — отказ до разбора (мусор в теле не даёт 415)', async () => {
    const { owner, second, client, verify } = await people(db())
    await verify(second)
    const garbage = Buffer.from('not an image')
    const rid = (await second.post('/recipes', shortRecipe)).body.id as string
    expect((await upload(owner, rid, garbage)).status).toBe(404) // чужой личный
    expect((await upload(client(), rid, garbage)).status).toBe(401)
    await second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect((await upload(owner, rid, garbage)).status).toBe(403) // чужой опубликованный
    const image = await picture(40, 30)
    for (let i = 0; i < 12; i++) expect((await upload(second, rid, image)).status).toBe(200)
    const over = await upload(second, rid, garbage)
    expect(over.status).toBe(409)
    expect(over.body.detail).toBe('у рецепта уже 12 фото')
  })

  it('разбор картинок идёт через очередь deps.images — и для фото, и для аватара; отказ в правах её не трогает', async () => {
    const gate = createImageGate()
    const run = vi.fn(gate.run)
    const { owner, second, verify } = await people(db(), { images: { run: run as typeof gate.run } })
    await verify(second)
    const rid = (await second.post('/recipes', shortRecipe)).body.id as string
    await upload(owner, rid, await picture(60, 40))
    expect(run).not.toHaveBeenCalled()
    expect((await upload(second, rid, await picture(60, 40))).status).toBe(200)
    expect(run).toHaveBeenCalledTimes(1)
    expect((await owner.put('/auth/me/avatar', await picture(60, 40), { 'content-type': 'image/png' })).status).toBe(200)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('из базы читается только нужное: превью — без оригинала, оригинал — без превью, чужому личному — ничего', async () => {
    const { owner, second, guest } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id as string
    const pid = (await upload(owner, rid, await picture(1200, 800))).body.id as string
    const sql = vi.spyOn(db().$client, 'query')
    const texts = () => sql.mock.calls.map(([query]) => typeof query === 'string' ? query : (query as { text: string }).text)
    const touched = async (path: string, client: Client) => {
      sql.mockClear()
      const res = await client.get(path)
      // байты читает запрос вида select "data" from … / select "thumb" from …
      return { res, data: texts().some(t => /select "data" from/.test(t)), thumb: texts().some(t => /select "thumb" from/.test(t)) }
    }
    const small = await touched(`/photos/${pid}?thumb=true`, owner)
    expect(small.res.status).toBe(200)
    expect(small.res.headers['content-type']).toBe('image/jpeg')
    expect(small).toMatchObject({ data: false, thumb: true })
    const full = await touched(`/photos/${pid}`, owner)
    expect(full.res.headers['content-type']).toBe('image/png')
    expect(full).toMatchObject({ data: true, thumb: false })
    for (const client of [second, guest]) {
      const hidden = await touched(`/photos/${pid}?thumb=true`, client)
      expect(hidden.res.status).toBe(404)
      expect(hidden).toMatchObject({ data: false, thumb: false })
    }
    // у старой строки превью нет — отдаётся оригинал
    await db().update(recipePhotos).set({ thumb: null }).where(eq(recipePhotos.id, pid))
    const old = await touched(`/photos/${pid}?thumb=true`, owner)
    expect(old.res.headers['content-type']).toBe('image/png')
    expect(old).toMatchObject({ data: true, thumb: false })
    sql.mockRestore()
  })
})

describeDb('тело рецепта', () => {
  const db = useTestDb()

  it('заметка больше 1 МиБ сохраняется (предел — как у nginx, 12 МБ); больше предела — 413 по-русски', async () => {
    const { owner } = await people(db())
    const big = { ...shortRecipe, notes: 'я'.repeat(600_000) } // ~1.2 МБ в UTF-8
    const created = await owner.post('/recipes', big)
    expect(created.status).toBe(200)
    expect((await owner.put(`/recipes/${created.body.id}`, { ...big, notes: 'ы'.repeat(700_000) })).status).toBe(200)
    const huge = { ...shortRecipe, notes: 'ё'.repeat(6_500_000) } // ~13 МБ
    for (const res of [await owner.post('/recipes', huge), await owner.put(`/recipes/${created.body.id}`, huge)]) {
      expect(res.status).toBe(413)
      expect(res.body.detail).toBe('тело запроса слишком большое')
    }
  }, 30_000)
})

describe('картинка: память', () => {
  const solid = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#c87828' } })

  it('цена разбора: PNG и WebP — целиком (4 канала, 16 бит — вдвое), обычный JPEG — почти ничего, прогрессивный — коэффициенты', () => {
    expect(decodeCost('image/png', { width: 1000, height: 1000, depth: 'uchar' })).toBe(4_000_000)
    expect(decodeCost('image/png', { width: 1000, height: 1000, depth: 'ushort' })).toBe(8_000_000)
    expect(decodeCost('image/jpeg', { width: 8000, height: 6000, isProgressive: false })).toBe(0)
    expect(decodeCost('image/jpeg', { width: 1000, height: 1000, isProgressive: true, chromaSubsampling: '4:2:0' })).toBe(3_000_000)
    expect(decodeCost('image/jpeg', { width: 1000, height: 1000, isProgressive: true, chromaSubsampling: '4:4:4' })).toBe(6_000_000)
  })

  it('обычное фото с телефона проходит: 12 и 50 Мпкс в JPEG, 12 Мпкс в PNG, прогрессивный на 12 Мпкс', async () => {
    for (const [width, height] of [[4000, 3000], [8000, 6250]] as const) {
      const { thumb } = await preparePhoto(await solid(width, height).jpeg().toBuffer())
      const meta = await sharp(thumb).metadata()
      expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(480)
    }
    expect((await preparePhoto(await solid(4000, 3000).png().toBuffer())).kind).toBe('image/png')
    expect((await preparePhoto(await solid(4000, 3000).jpeg({ progressive: true }).toBuffer())).kind).toBe('image/jpeg')
  }, 60_000)

  it('то, что разворачивается в сотни мегабайт, — Unsupported: PNG на 36 Мпкс, 16-битный PNG на 12 Мпкс, прогрессивный JPEG на 42 Мпкс', async () => {
    await expect(preparePhoto(await solid(6000, 6000).png().toBuffer())).rejects.toBeInstanceOf(Unsupported)
    await expect(preparePhoto(await solid(4000, 3000).toColourspace('rgb16').png().toBuffer())).rejects.toBeInstanceOf(Unsupported)
    await expect(preparePhoto(await solid(7000, 6000).jpeg({ progressive: true }).toBuffer())).rejects.toBeInstanceOf(Unsupported)
  }, 60_000)
})

describe('очередь разбора картинок', () => {
  it('не больше одной за раз, остальные ждут по порядку', async () => {
    const gate = createImageGate(1, 8)
    let active = 0
    let peak = 0
    const order: number[] = []
    const task = (n: number) => gate.run(async () => {
      active += 1
      peak = Math.max(peak, active)
      await delay(10)
      order.push(n)
      active -= 1
      return n
    })
    expect(await Promise.all([1, 2, 3, 4].map(task))).toEqual([1, 2, 3, 4])
    expect(peak).toBe(1)
    expect(order).toEqual([1, 2, 3, 4])
  })

  it('ждущих больше предела — отказ 429, место освобождается и после ошибки задачи', async () => {
    const gate = createImageGate(1, 1)
    let open = () => {}
    const blocker = gate.run(() => new Promise<void>((resolve) => { open = resolve }))
    const waiting = gate.run(() => Promise.resolve('ждал'))
    await expect(gate.run(() => Promise.resolve('лишний'))).rejects.toMatchObject({ status: 429 })
    open()
    await blocker
    expect(await waiting).toBe('ждал')
    await expect(gate.run(() => Promise.reject(new Error('сбой')))).rejects.toThrow('сбой')
    expect(await gate.run(() => Promise.resolve('снова'))).toBe('снова')
  })
})

describe('тело — картинка: отказ по размеру', () => {
  /** Парсер, который acceptRawBody ставит на область, и поток-подмена. */
  function parser(maxBytes: number) {
    let handler: ((request: unknown, payload: EventEmitter, done: (error: Error | null, body?: Buffer) => void) => void) | undefined
    acceptRawBody({
      removeAllContentTypeParsers: () => undefined,
      addContentTypeParser: ((_type: unknown, fn: typeof handler) => { handler = fn }) as never,
    }, maxBytes, 'слишком большое')
    const payload = new EventEmitter()
    const done = vi.fn()
    const resume = vi.fn()
    handler?.({ headers: {}, raw: { resume } }, payload, done)
    return { payload, done, resume }
  }

  it('413 уходит на первом лишнем куске, не дожидаясь конца тела; остаток не копится и не склеивается', () => {
    const concat = vi.spyOn(Buffer, 'concat')
    const { payload, done, resume } = parser(10)
    payload.emit('data', Buffer.alloc(6))
    payload.emit('data', Buffer.alloc(6)) // 12 > 10
    expect(done).toHaveBeenCalledTimes(1)
    expect(done.mock.calls[0]?.[0]).toMatchObject({ status: 413, message: 'слишком большое' })
    expect(resume).toHaveBeenCalled()
    for (let i = 0; i < 5; i++) payload.emit('data', Buffer.alloc(6)) // остаток тела дочитывается
    payload.emit('end')
    expect(done).toHaveBeenCalledTimes(1)
    expect(concat).not.toHaveBeenCalled()
    concat.mockRestore()
  })

  it('в пределах — целое тело одним куском', () => {
    const { payload, done } = parser(10)
    payload.emit('data', Buffer.from('abcde'))
    payload.emit('data', Buffer.from('fghij'))
    payload.emit('end')
    expect(done).toHaveBeenCalledWith(null, Buffer.from('abcdefghij'))
  })
})
