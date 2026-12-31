// Обсуждение рецепта: комментарии, ответы в одну ветку, правка и удаление, голоса за рецепт и комментарии, счётчики
// (service/tests/test_discussion.py).
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { comments } from '../src/db/schema'
import { createAuthLimits } from '../src/throttle'
import { describeDb, useTestDb } from './db'
import { createClient, makeApp } from './helpers'
import { people, publishedRecipe, shortRecipe } from './recipe'

interface Comment { id: string; text: string; parentId: string | null; canEdit: boolean; canDelete: boolean; likes: number; vote: number }

describeDb('обсуждение', () => {
  const db = useTestDb()

  // test_comments_and_replies
  it('комментарии и ответы: ответ на ответ — в ту же ветку; гость читает, но не пишет', async () => {
    const { owner, second, guest } = await people(db())
    const rid = await publishedRecipe(owner)
    expect((await guest.post(`/recipes/${rid}/comments`, { text: 'Привет' })).status).toBe(401)
    expect((await second.post(`/recipes/${rid}/comments`, { text: '   ' })).status).toBe(400)

    const first = (await second.post(`/recipes/${rid}/comments`, { text: 'Какой зазор валков?' })).body
    expect(first).toMatchObject({ author: { name: 'second' }, canEdit: true, canDelete: true, parentId: null, deleted: false, edited: false })
    const answer = (await owner.post(`/recipes/${rid}/comments`, { text: '0,8 мм', parentId: first.id })).body
    const deeper = (await second.post(`/recipes/${rid}/comments`, { text: 'Спасибо!', parentId: answer.id })).body
    expect(answer.parentId).toBe(first.id)
    expect(deeper.parentId).toBe(first.id) // ответ на ответ — в ветку

    const listed = (await guest.get(`/recipes/${rid}/comments`)).body as Comment[] // читать может и гость
    expect(listed.map(c => c.text)).toEqual(['Какой зазор валков?', '0,8 мм', 'Спасибо!'])
    expect(listed.some(c => c.canEdit || c.canDelete)).toBe(false)
    expect((await guest.get('/recipes')).body[0].comments).toBe(3)
    expect((await guest.get(`/recipes/${rid}`)).body.meta.comments).toBe(3)
  })

  it('текст: до 2000 знаков после обрезки пробелов, длиннее — 400; больше 4000 — 422; ответ — только на комментарий этого же рецепта', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const long = await second.post(`/recipes/${rid}/comments`, { text: 'я'.repeat(2001) })
    expect(long.status).toBe(400)
    expect(long.body.detail).toBe('комментарий длиннее 2000 знаков — сократите')
    expect((await second.post(`/recipes/${rid}/comments`, { text: ` ${'я'.repeat(2000)} ` })).status).toBe(200)
    expect((await second.post(`/recipes/${rid}/comments`, { text: 'я'.repeat(4001) })).status).toBe(422)

    const other = await publishedRecipe(owner)
    const there = (await owner.post(`/recipes/${other}/comments`, { text: 'Там' })).body
    const wrong = await second.post(`/recipes/${rid}/comments`, { text: 'Тут', parentId: there.id })
    expect(wrong.status).toBe(400)
    expect(wrong.body.detail).toBe('ответ — только на комментарий этого рецепта')
    expect((await second.post(`/recipes/${rid}/comments`, { text: 'Тут', parentId: 'мусор' })).status).toBe(404)
  })

  // test_edit_and_delete
  it('правка и удаление: чужое нельзя, с ответами остаётся пустым, последний ответ уносит и пустого родителя', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const mine = (await second.post(`/recipes/${rid}/comments`, { text: 'Сварил' })).body
    const theirs = (await owner.post(`/recipes/${rid}/comments`, { text: 'Как вышло?', parentId: mine.id })).body

    expect((await second.patch(`/comments/${theirs.id}`, { text: 'Взлом' })).status).toBe(403)
    const edited = (await second.patch(`/comments/${mine.id}`, { text: 'Сварил дважды' })).body
    expect(edited).toMatchObject({ text: 'Сварил дважды', edited: true })
    expect((await second.delete(`/comments/${theirs.id}`)).status).toBe(403) // чужое — только администратору

    expect((await second.delete(`/comments/${mine.id}`)).body).toEqual({ ok: true }) // с ответом — остаётся пустым
    const shown = (await second.get(`/recipes/${rid}/comments`)).body
    expect(shown[0]).toMatchObject({ deleted: true, text: '', author: null, canEdit: false, canDelete: false })
    expect((await second.patch(`/comments/${mine.id}`, { text: 'Воскрес' })).status).toBe(403) // удалённый не правят
    expect((await second.get('/recipes')).body[0].comments).toBe(1) // удалённые не считаются

    await owner.delete(`/comments/${theirs.id}`) // последний ответ — уходит и пустой
    expect((await second.get(`/recipes/${rid}/comments`)).body).toEqual([])
  })

  it('удаление без ответов — совсем; удалённый родитель с другим ответом остаётся', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const root = (await second.post(`/recipes/${rid}/comments`, { text: 'Корень' })).body
    const a = (await owner.post(`/recipes/${rid}/comments`, { text: 'А', parentId: root.id })).body
    const b = (await owner.post(`/recipes/${rid}/comments`, { text: 'Б', parentId: root.id })).body
    await second.delete(`/comments/${root.id}`)
    await owner.delete(`/comments/${a.id}`)
    expect(((await owner.get(`/recipes/${rid}/comments`)).body as Comment[]).map(c => c.id)).toEqual([root.id, b.id])
    await owner.delete(`/comments/${b.id}`)
    expect((await owner.get(`/recipes/${rid}/comments`)).body).toEqual([])
  })

  // test_admin_removes_someone_elses_comment
  it('администратор удаляет чужой комментарий', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const spam = (await second.post(`/recipes/${rid}/comments`, { text: 'Спам' })).body
    expect((await owner.get(`/recipes/${rid}/comments`)).body[0].canDelete).toBe(true)
    await owner.delete(`/comments/${spam.id}`)
    expect((await owner.get(`/recipes/${rid}/comments`)).body).toEqual([])
  })

  // test_votes
  it('голоса за рецепт и комментарии: гость — 401, за своё — 403, не −1/0/1 — 400, счётчики и «мой голос»', async () => {
    const { owner, second, guest } = await people(db())
    const rid = await publishedRecipe(owner)
    expect((await guest.put(`/recipes/${rid}/vote`, { value: 1 })).status).toBe(401)
    expect((await owner.put(`/recipes/${rid}/vote`, { value: 1 })).status).toBe(403) // за свой — нельзя
    expect((await second.put(`/recipes/${rid}/vote`, { value: 5 })).status).toBe(400)

    expect((await second.put(`/recipes/${rid}/vote`, { value: 1 })).body).toEqual({ likes: 1, dislikes: 0, vote: 1 })
    expect((await second.put(`/recipes/${rid}/vote`, { value: -1 })).body).toEqual({ likes: 0, dislikes: 1, vote: -1 })
    expect((await second.get(`/recipes/${rid}`)).body.meta.vote).toBe(-1)
    const card = (await guest.get('/recipes')).body[0]
    expect([card.likes, card.dislikes]).toEqual([0, 1])
    expect((await second.put(`/recipes/${rid}/vote`, { value: 0 })).body).toEqual({ likes: 0, dislikes: 0, vote: 0 })

    const c = (await owner.post(`/recipes/${rid}/comments`, { text: 'Варите на здоровье' })).body
    expect((await owner.put(`/comments/${c.id}/vote`, { value: 1 })).status).toBe(403)
    expect((await guest.put(`/comments/${c.id}/vote`, { value: 1 })).status).toBe(401)
    expect((await second.put(`/comments/${c.id}/vote`, { value: 3 })).status).toBe(400)
    expect((await second.put(`/comments/${c.id}/vote`, { value: 1 })).body).toMatchObject({ likes: 1, dislikes: 0, vote: 1 })
    const shown = (await second.get(`/recipes/${rid}/comments`)).body[0]
    expect([shown.likes, shown.vote]).toEqual([1, 1])
    expect((await guest.get(`/recipes/${rid}/comments`)).body[0].vote).toBe(0)
    expect((await second.put(`/comments/${c.id}/vote`, { value: 0 })).body).toEqual({ likes: 0, dislikes: 0, vote: 0 })
  })

  it('за удалённый комментарий голосовать нельзя — 400', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const root = (await second.post(`/recipes/${rid}/comments`, { text: 'Корень' })).body
    await owner.post(`/recipes/${rid}/comments`, { text: 'Ответ', parentId: root.id })
    await second.delete(`/comments/${root.id}`)
    const res = await owner.put(`/comments/${root.id}/vote`, { value: 1 })
    expect(res.status).toBe(400)
    expect(res.body.detail).toBe('комментарий удалён')
  })

  // test_private_recipe_discussion_hidden
  it('обсуждение личного рецепта скрыто от всех, кроме автора', async () => {
    const { owner, second, guest } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id // личный
    expect((await owner.post(`/recipes/${rid}/comments`, { text: 'Заметка себе' })).status).toBe(200)
    expect((await second.get(`/recipes/${rid}/comments`)).status).toBe(404)
    expect((await second.post(`/recipes/${rid}/comments`, { text: 'Эй' })).status).toBe(404)
    expect((await second.put(`/recipes/${rid}/vote`, { value: 1 })).status).toBe(404)
    expect((await guest.get(`/recipes/${rid}/comments`)).status).toBe(404)
  })

  it('комментарий личного рецепта не видно и по его адресу: правка, удаление, голос — 404', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const c = (await owner.post(`/recipes/${rid}/comments`, { text: 'Заметка' })).body
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'private' })
    expect((await second.patch(`/comments/${c.id}`, { text: 'x' })).status).toBe(404)
    expect((await second.delete(`/comments/${c.id}`)).status).toBe(404)
    expect((await second.put(`/comments/${c.id}/vote`, { value: 1 })).status).toBe(404)
  })

  // test_deleted_recipe_takes_discussion
  it('удалённый рецепт уносит обсуждение', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    const c = (await second.post(`/recipes/${rid}/comments`, { text: 'Вкусно' })).body
    await owner.delete(`/recipes/${rid}`)
    expect((await second.delete(`/comments/${c.id}`)).status).toBe(404)
    expect(await db().select().from(comments).where(eq(comments.id, c.id))).toEqual([])
  })

  // test_comment_rate_limit
  it('не больше 5 комментариев в минуту: шестой — 429; ошибки не засчитываются', async () => {
    const { owner, second } = await people(db())
    const rid = await publishedRecipe(owner)
    for (let i = 0; i < 3; i++) expect((await second.post(`/recipes/${rid}/comments`, { text: '  ' })).status).toBe(400)
    for (let i = 0; i < 5; i++) expect((await second.post(`/recipes/${rid}/comments`, { text: `Комментарий ${i}` })).status).toBe(200)
    const sixth = await second.post(`/recipes/${rid}/comments`, { text: 'Шестой' })
    expect(sixth.status).toBe(429)
    expect(sixth.body.detail).toMatch(/^слишком часто — попробуйте через \d+ мин$/)
    expect((await owner.post(`/recipes/${rid}/comments`, { text: 'Другой человек' })).status).toBe(200)
  })

  it('лимит в час: 60 комментариев, на 61-й — 429, потом окно сдвигается (часы подменяются)', async () => {
    let now = 0
    const app = await makeApp({}, db(), { limits: createAuthLimits(() => now) })
    const owner = createClient(app)
    await owner.signup('o@test.local', 'password123', 'owner')
    const rid = (await owner.post('/recipes', shortRecipe)).body.id // личный: автору комментировать можно
    for (let i = 0; i < 60; i++) {
      now = i * 61 // раз в 61 с: «5 в минуту» не мешает
      expect((await owner.post(`/recipes/${rid}/comments`, { text: `№${i}` })).status).toBe(200)
    }
    now = 3599
    expect((await owner.post(`/recipes/${rid}/comments`, { text: 'Лишний' })).status).toBe(429)
    now = 3700 // первый комментарий вышел из часа
    expect((await owner.post(`/recipes/${rid}/comments`, { text: 'Снова' })).status).toBe(200)
  })
})
