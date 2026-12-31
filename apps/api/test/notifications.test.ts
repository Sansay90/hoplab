// Уведомления на сайте: автору рецепта — о комментарии, автору комментария — об ответе, о своём — никому; прочитано,
// удаление комментария, снятие рецепта с публикации; push — по настройке (service/tests/test_notifications.py).
// Напоминания о брожении создают те же функции (kind: 'brew') — их сценарии — шаг 5 плана.
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { brews, comments, notifications } from '../src/db/schema'
import type { BusMessage } from '../src/events'
import { notify } from '../src/notifications'
import { excerpt } from '../src/notifications/service'
import { describeDb, useTestDb } from './db'
import type { Client } from './helpers'
import { people, publishedRecipe, shortRecipe } from './recipe'

const unread = async (client: Client) => (await client.get('/notifications/unread')).body.count as number
const idOf = async (client: Client) => (await client.get('/auth/me')).body.id as string

describe('текст в уведомлении', () => {
  it('одной строкой, обрезается с многоточием', () => {
    expect(excerpt('  Какой\nзазор   валков? ')).toBe('Какой зазор валков?')
    expect(excerpt('я'.repeat(200), 140)).toBe(`${'я'.repeat(139)}…`)
    expect(excerpt('я'.repeat(140), 140)).toBe('я'.repeat(140))
  })
})

describeDb('уведомления', () => {
  const db = useTestDb()

  // test_who_gets_notified
  it('кто получает: автор рецепта — о комментарии, адресат — об ответе; о своём не сообщаем', async () => {
    const { owner, second, guest, client, outbox } = await people(db())
    const other = client()
    await other.signup('other@test.local', 'password123', 'other')
    const rid = await publishedRecipe(owner)
    expect((await guest.get('/notifications')).status).toBe(401)
    expect((await guest.get('/notifications/unread')).status).toBe(401)
    expect(outbox.letters.length).toBeGreaterThan(0)

    const question = (await second.post(`/recipes/${rid}/comments`, { text: 'Какой зазор валков?' })).body
    expect(await unread(owner)).toBe(1)
    expect(await unread(second)).toBe(0) // о своём — не сообщаем

    const [n] = (await owner.get('/notifications')).body
    expect(n).toMatchObject({
      kind: 'comment', read: false, actor: { name: 'second' }, recipe: { id: rid, name: shortRecipe.name },
      commentId: question.id, text: 'Какой зазор валков?', brew: null, title: null,
    })

    const answer = (await owner.post(`/recipes/${rid}/comments`, { text: '0,8 мм', parentId: question.id })).body
    expect(await unread(second)).toBe(1)
    expect(await unread(owner)).toBe(1) // свой ответ автору не приходит
    expect((await second.get('/notifications')).body[0].kind).toBe('reply')

    // ответ на ответ встаёт в ветку, но узнаёт о нём тот, кому ответили; автор рецепта — одно уведомление
    await other.post(`/recipes/${rid}/comments`, { text: 'А для пшеницы?', parentId: answer.id })
    expect(((await owner.get('/notifications')).body as { kind: string }[]).map(x => x.kind)).toEqual(['reply', 'comment'])
    expect(await unread(second)).toBe(1)
  })

  it('автор рецепта и адресат — один человек: одно уведомление, «ответ»; ответ на удалённый — только автору рецепта', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const mine = (await owner.post(`/recipes/${rid}/comments`, { text: 'Вопрос себе' })).body
    await second.post(`/recipes/${rid}/comments`, { text: 'Отвечу', parentId: mine.id })
    expect(((await owner.get('/notifications')).body as { kind: string }[]).map(x => x.kind)).toEqual(['reply'])

    const root = (await second.post(`/recipes/${rid}/comments`, { text: 'Корень' })).body
    await owner.post(`/recipes/${rid}/comments`, { text: 'Ответ', parentId: root.id })
    await second.delete(`/comments/${root.id}`) // остаётся пустым: у него есть ответ
    const before = await unread(second)
    await owner.post(`/recipes/${rid}/comments`, { text: 'Ещё ответ', parentId: root.id })
    expect(await unread(second)).toBe(before) // автору удалённого — не сообщаем
  })

  // test_read
  it('прочитано: выбранные (чужие и мусор молча пропускаются) или все', async () => {
    const { owner, second, client } = await people(db())
    const other = client()
    await other.signup('other@test.local', 'password123', 'other')
    const rid = await publishedRecipe(owner)
    const first = (await second.post(`/recipes/${rid}/comments`, { text: 'Сварил' })).body
    await second.post(`/recipes/${rid}/comments`, { text: 'Вышло отлично' })
    const [newest, oldest] = (await owner.get('/notifications')).body
    expect(oldest.commentId).toBe(first.id) // новые первыми

    await other.post('/notifications/read', { ids: [newest.id] }) // чужое отметить нельзя — молча
    expect(await unread(owner)).toBe(2)
    expect((await owner.post('/notifications/read', { ids: [newest.id, 'мусор'] })).body).toEqual({ ok: true })
    expect(await unread(owner)).toBe(1)
    expect(((await owner.get('/notifications')).body as { read: boolean }[]).map(x => x.read)).toEqual([true, false])
    await owner.post('/notifications/read', {})
    expect(await unread(owner)).toBe(0)
  })

  it('ids: [] — не отмечает ничего', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    await second.post(`/recipes/${rid}/comments`, { text: 'Привет' })
    await owner.post('/notifications/read', { ids: [] })
    expect(await unread(owner)).toBe(1)
  })

  // test_deleted_comment_takes_its_notices
  it('удалённый комментарий уносит свои уведомления', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const question = (await second.post(`/recipes/${rid}/comments`, { text: 'Вопрос' })).body
    const answer = (await owner.post(`/recipes/${rid}/comments`, { text: 'Ответ', parentId: question.id })).body
    await second.delete(`/comments/${question.id}`) // с ответом — остаётся пустым
    expect((await owner.get('/notifications')).body).toEqual([])
    await owner.delete(`/comments/${answer.id}`) // без ответов — совсем
    expect((await second.get('/notifications')).body).toEqual([])
  })

  // test_unpublished_recipe_hides_notices
  it('рецепт сняли с публикации: его уведомления не видны тем, кому не виден он сам', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const question = (await second.post(`/recipes/${rid}/comments`, { text: 'Вопрос' })).body
    await owner.post(`/recipes/${rid}/comments`, { text: 'Ответ', parentId: question.id })
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'private' })
    expect((await second.get('/notifications')).body).toEqual([])
    expect(await unread(second)).toBe(0) // рецепт больше не виден
    expect((await owner.get('/notifications')).body).toHaveLength(1) // свой — виден
  })

  it('невидимые уведомления не вытесняют видимые из ленты: видимость — условием запроса, до LIMIT', async () => {
    const { owner, second } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id as string // личный рецепт: второму не виден
    const to = await idOf(second)
    const day = (n: number) => new Date(Date.UTC(2026, 0, n))
    await db().insert(notifications).values([
      { userId: to, kind: 'brew', data: { title: 'Давно', text: 'видно' }, createdAt: day(1) },
      ...Array.from({ length: 60 }, (_, i) => ({
        userId: to, kind: 'comment', recipeId: rid, data: { title: 'скрыто', text: 'скрыто' }, createdAt: day(2 + (i % 20)),
      })),
    ])
    const feed = (await second.get('/notifications')).body as { title: string | null }[]
    expect(feed.map(n => n.title)).toEqual(['Давно'])
    expect(await unread(second)).toBe(1)
  })

  // test_push_follows_setting
  it('push о комментарии уходит автору по настройке; на сайте — всегда', async () => {
    const { owner, second, pushes } = await people(db())
    const rid = await publishedRecipe(owner)
    expect((await owner.get('/notifications/settings')).body).toEqual({ pushComments: true, pushBrews: true })

    const c = (await second.post(`/recipes/${rid}/comments`, { text: 'Какой зазор валков?' })).body
    expect(pushes).toHaveLength(1)
    expect(pushes[0]).toEqual({
      userId: await idOf(owner),
      note: {
        title: `Новый комментарий к рецепту «${shortRecipe.name}»`, body: 'second: Какой зазор валков?',
        tag: `comment-${c.id}`, url: `/recipes/${rid}#c-${c.id}`,
      },
    })

    expect((await owner.put('/notifications/settings', { pushComments: false })).body).toEqual({ pushComments: false, pushBrews: true })
    await second.post(`/recipes/${rid}/comments`, { text: 'Ещё вопрос' })
    expect(pushes).toHaveLength(1)
    expect(await unread(owner)).toBe(2) // на сайте — всё равно
    expect((await owner.put('/notifications/settings', { pushBrews: false })).body).toEqual({ pushComments: false, pushBrews: false })
    expect((await owner.put('/notifications/settings', {})).body).toEqual({ pushComments: false, pushBrews: false })
  })

  it('push об ответе: другой заголовок; текст в push — до 100 знаков', async () => {
    const { owner, second, pushes } = await people(db())
    const rid = await publishedRecipe(owner)
    const q = (await second.post(`/recipes/${rid}/comments`, { text: 'Вопрос' })).body
    pushes.length = 0
    await owner.post(`/recipes/${rid}/comments`, { text: 'я'.repeat(300), parentId: q.id })
    expect(pushes).toHaveLength(1)
    expect(pushes[0]?.userId).toBe(await idOf(second))
    expect(pushes[0]?.note.title).toBe(`Вам ответили в рецепте «${shortRecipe.name}»`)
    expect(pushes[0]?.note.body).toBe(`owner: ${'я'.repeat(99)}…`)
  })

  it('лента живая: правка комментария и переименование рецепта видны; data записана снимком', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const c = (await second.post(`/recipes/${rid}/comments`, { text: 'Было так' })).body
    await second.patch(`/comments/${c.id}`, { text: 'Стало иначе' })
    await owner.put(`/recipes/${rid}`, { ...shortRecipe, name: 'Новое имя' })
    const [n] = (await owner.get('/notifications')).body
    expect(n).toMatchObject({ text: 'Стало иначе', recipe: { name: 'Новое имя' } })
    const [row] = await db().select().from(notifications)
    expect(row?.data).toEqual({
      title: `Новый комментарий к рецепту «${shortRecipe.name}»`, text: 'second: Было так',
    })
  })

  it('публичные функции: напоминание (kind brew) — в ленте с варкой, push по настройке pushBrews, вкладкам — notice', async () => {
    const { app, owner, second, pushes } = await people(db())
    const [me, other] = [await idOf(owner), await idOf(second)]
    const [brew] = await db().insert(brews).values({ userId: me, name: 'Пилснер', source: 'manual' }).returning({ id: brews.id })
    const seen: BusMessage[] = []
    const stop = app.deps.events.subscribe(me, { send: m => void seen.push(m), close: () => undefined })
    const reminder = (userId: string) => ({
      userId, kind: 'brew' as const, brewId: brew?.id ?? '', data: { title: 'Пора мерить плотность', text: 'Ферментация идёт 3 дня' },
      push: { title: 'Пора мерить плотность — «Пилснер»', body: 'Ферментация идёт 3 дня', tag: `ferment-${brew?.id}`, url: `/brews/${brew?.id}` },
    })

    await notify(app.deps, [reminder(me)])
    expect(seen).toEqual([{ type: 'notice', data: {} }])
    expect(pushes).toHaveLength(1)
    expect((await owner.get('/notifications')).body[0]).toEqual({
      id: expect.any(String) as string, kind: 'brew', createdAt: expect.any(Number) as number, read: false, actor: null, recipe: null,
      commentId: null, brew: { id: brew?.id, name: 'Пилснер' }, title: 'Пора мерить плотность', text: 'Ферментация идёт 3 дня',
    })
    expect(await unread(owner)).toBe(1)

    await owner.put('/notifications/settings', { pushBrews: false })
    await notify(app.deps, [reminder(me)])
    expect(pushes).toHaveLength(1) // push выключен, на сайте — есть
    expect(await unread(owner)).toBe(2)
    expect(seen).toHaveLength(2)

    await notify(app.deps, [reminder(other)]) // чужому — не нам
    expect(seen).toHaveLength(2)
    stop()
  })

  it('перенесённые из старой базы (data = {}) показываются: у напоминания — без заголовка', async () => {
    const { owner } = await people(db())
    const me = await idOf(owner)
    const [brew] = await db().insert(brews).values({ userId: me, name: 'Старая', source: 'manual' }).returning({ id: brews.id })
    await db().insert(notifications).values({ userId: me, kind: 'brew', brewId: brew?.id ?? '', data: {} })
    expect((await owner.get('/notifications')).body[0]).toMatchObject({ kind: 'brew', title: null, text: '' })
    await db().delete(brews).where(eq(brews.id, brew?.id ?? ''))
    expect((await owner.get('/notifications')).body).toEqual([]) // партия удалена — уведомление ушло каскадом
  })

  it('лента — последние 50', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const me = await idOf(owner)
    const author = await idOf(second)
    const [c] = await db().insert(comments).values({ recipeId: rid, userId: author, text: 'x' }).returning()
    await db().insert(notifications).values(Array.from({ length: 55 }, () => ({
      userId: me, kind: 'comment', actorId: author, recipeId: rid, commentId: c?.id ?? '', data: {},
    })))
    expect((await owner.get('/notifications')).body).toHaveLength(50)
    expect(await unread(owner)).toBe(55)
  })
})
