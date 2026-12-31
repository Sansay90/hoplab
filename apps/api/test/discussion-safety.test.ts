// Обсуждение под гонками и после снятия рецепта с публикации: уведомления только тем, кто видит рецепт; удаление и
// ответ, правка и голос не расходятся; лимит комментариев не обходится параллельными запросами; запись уведомлений целиком.
import { and, eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { commentVotes, comments, notifications } from '../src/db/schema'
import { createEventBus } from '../src/events'
import type { BusMessage } from '../src/events'
import { notify } from '../src/notifications'
import { describeDb, useTestDb } from './db'
import type { Client } from './helpers'
import { createPushOutbox } from './helpers'
import { race } from './race'
import { people, publishedRecipe } from './recipe'

const idOf = async (client: Client) => (await client.get('/auth/me')).body.id as string

describeDb('обсуждение', () => {
  const db = useTestDb()

  it('2001 эмодзи — 400 «комментарий длиннее 2000 знаков», 4001 — 422', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const long = await second.post(`/recipes/${rid}/comments`, { text: '😀'.repeat(2001) })
    expect(long.status).toBe(400)
    expect(long.body.detail).toBe('комментарий длиннее 2000 знаков — сократите')
    expect((await second.post(`/recipes/${rid}/comments`, { text: '😀'.repeat(4001) })).status).toBe(422)
    expect((await second.post(`/recipes/${rid}/comments`, { text: '😀'.repeat(2000) })).status).toBe(200)
  })

  it('рецепт сняли с публикации — ответ автора не уходит бывшему участнику: ни строки, ни SSE, ни push, ни в ленте', async () => {
    const messages: [string, BusMessage][] = []
    const bus = createEventBus()
    const events = { ...bus, publish: (userId: string, message: BusMessage) => { messages.push([userId, message]); bus.publish(userId, message) } }
    const outbox = createPushOutbox()
    const { owner, second } = await people(db(), { events, pusher: outbox.pusher })
    const rid = await publishedRecipe(owner)
    const question = (await second.post(`/recipes/${rid}/comments`, { text: 'Вопрос' })).body
    const secondId = await idOf(second)
    messages.length = 0
    outbox.sent.length = 0
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'private' })

    const reply = await owner.post(`/recipes/${rid}/comments`, { text: 'Секретный ответ', parentId: question.id })
    expect(reply.status).toBe(200)
    expect(await db().select().from(notifications).where(eq(notifications.userId, secondId))).toHaveLength(0)
    expect(messages.filter(([user]) => user === secondId)).toEqual([])
    expect(outbox.sent.filter(p => p.userId === secondId)).toEqual([])
    expect((await second.get('/notifications')).body).toEqual([])
  })

  it('удаление корня и ответ на него идут по очереди: сохранённый ответ не стирается каскадом', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const root = (await owner.post(`/recipes/${rid}/comments`, { text: 'Корень' })).body
    const [first, other] = await race(db(), rid, async () => undefined, () => Promise.all([
      owner.delete(`/comments/${root.id}`),
      second.post(`/recipes/${rid}/comments`, { text: 'Ответ', parentId: root.id }),
    ]))
    expect(first.status).toBe(200)
    expect([200, 404]).toContain(other.status)
    const rows = await db().select().from(comments).where(eq(comments.recipeId, rid))
    if (other.status === 200) {
      // ответ сохранён и на месте, корень — пустой удалённый
      expect(rows.map(r => r.text).toSorted()).toEqual(['', 'Ответ'])
      expect(rows.find(r => r.text === '')?.deletedAt).not.toBeNull()
    } else {
      expect(rows).toEqual([])
    }
  })

  it('два последних ответа удаляются одновременно — пустой удалённый корень уходит', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const [ownerId, secondId] = [await idOf(owner), await idOf(second)]
    for (let round = 0; round < 20; round++) {
      // сразу строками: лимит комментариев не даёт столько написать через API
      const [root] = await db().insert(comments).values({ recipeId: rid, userId: ownerId, text: '', deletedAt: new Date() }).returning()
      const rows = await db().insert(comments).values([
        { recipeId: rid, userId: secondId, parentId: root?.id ?? null, text: 'раз' },
        { recipeId: rid, userId: ownerId, parentId: root?.id ?? null, text: 'два' },
      ]).returning()
      const results = await Promise.all(rows.map(row => owner.delete(`/comments/${row.id}`)))
      expect(results.map(r => r.status)).toEqual([200, 200])
      expect(await db().select().from(comments).where(eq(comments.recipeId, rid))).toEqual([])
    }
  }, 60_000)

  it('комментарий исчез или удалён посреди правки и голоса: 404 / 403 / 400, не 500 и не запись в удалённое', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const mk = async () => (await second.post(`/recipes/${rid}/comments`, { text: 'текст' })).body.id as string

    // физически удалён
    let cid = await mk()
    const gone = await race(db(), rid, async (tx) => { await tx.delete(comments).where(eq(comments.id, cid)) }, () => Promise.all([
      second.patch(`/comments/${cid}`, { text: 'правка' }), owner.put(`/comments/${cid}/vote`, { value: 1 }),
    ]))
    expect(gone.map(r => r.status)).toEqual([404, 404])

    // удалён мягко (остался пустым)
    cid = await mk()
    const soft = await race(
      db(), rid, async (tx) => { await tx.update(comments).set({ text: '', deletedAt: new Date() }).where(eq(comments.id, cid)) },
      () => Promise.all([second.patch(`/comments/${cid}`, { text: 'правка' }), owner.put(`/comments/${cid}/vote`, { value: 1 })]),
    )
    expect(soft.map(r => r.status)).toEqual([403, 400])
    const [row] = await db().select().from(comments).where(eq(comments.id, cid))
    expect(row?.text).toBe('')
    expect(await db().select().from(commentVotes).where(and(eq(commentVotes.commentId, cid)))).toEqual([])
  })

  it('лимит комментариев: параллельные запросы не обходят его, неудавшиеся не занимают место', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const parallel = await Promise.all(Array.from({ length: 8 }, (_, i) => second.post(`/recipes/${rid}/comments`, { text: `№${i}` })))
    const statuses = parallel.map(r => r.status).toSorted()
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429, 429])
    expect(parallel.find(r => r.status === 429)?.body.detail).toMatch(/^слишком часто — попробуйте через \d+ мин$/)
  })

  it('неудачные попытки место не занимают: пять отказов, затем пять комментариев проходят', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    for (let i = 0; i < 5; i++) {
      expect((await second.post(`/recipes/${rid}/comments`, { text: 'ответ в никуда', parentId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404)
    }
    for (let i = 0; i < 5; i++) expect((await second.post(`/recipes/${rid}/comments`, { text: `№${i}` })).status).toBe(200)
    expect((await second.post(`/recipes/${rid}/comments`, { text: 'шестой' })).status).toBe(429)
  })
})

describeDb('notify(): пачка пишется целиком', () => {
  const db = useTestDb()

  it('сбой на второй записи — первая откатывается, вкладкам и push ничего не уходит', async () => {
    const { owner } = await people(db())
    const me = await idOf(owner)
    const bus = createEventBus()
    const seen: string[] = []
    bus.subscribe(me, { send: () => void seen.push('notice'), close: () => undefined })
    const outbox = createPushOutbox()
    const deps = { db: db(), events: bus, pusher: outbox.pusher }
    const note = { title: 'T', body: 'B', tag: 't', url: '/x' }
    const item = (userId: string) => ({ userId, kind: 'brew' as const, data: { title: 'T', text: 'B' }, push: note })
    await expect(notify(deps, [item(me), item('00000000-0000-4000-8000-000000000000')])).rejects.toThrow()
    expect(await db().select().from(notifications)).toEqual([])
    expect(seen).toEqual([])
    expect(outbox.sent).toEqual([])
    expect(await notify(deps, [item(me)])).toHaveLength(1)
    expect(seen).toEqual(['notice'])
  })
})
