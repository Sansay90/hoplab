// Роли: гость, пользователь, администратор — что видно и что можно (service/tests/test_roles.py). «Пивоварня и партии»
// (`/state` для гостя) — в тестах своих разделов.
import { expect, it } from 'vitest'
import { describeDb, useTestDb } from './db'
import { createClient, createOutbox, makeApp } from './helpers'
import { shortRecipe } from './recipe'

describeDb('роли', () => {
  const db = useTestDb()

  /** owner — администратор с подтверждённой почтой; second — пользователь без подтверждения; guest — гость. */
  async function people() {
    const outbox = createOutbox()
    const app = await makeApp({}, db(), { mailer: outbox.mailer })
    const [owner, second, guest] = [createClient(app), createClient(app), createClient(app)]
    await owner.signup('owner@test.local', 'password123', 'owner')
    await owner.post('/auth/verify', { token: outbox.link('verify') })
    await second.signup('second@test.local', 'password123', 'second')
    return { owner, second, guest, outbox }
  }

  it('роли назначены: первый — администратор, второй — пользователь', async () => {
    const { owner, second } = await people()
    expect((await owner.get('/auth/me')).body.role).toBe('admin')
    expect((await second.get('/auth/me')).body.role).toBe('user')
  })

  it('подтверждение почты — только по своей ссылке и только своей почты', async () => {
    const { second, outbox } = await people()
    expect((await second.get('/auth/me')).body.emailVerified).toBe(false)
    await second.post('/auth/verify/resend')
    await second.post('/auth/verify', { token: outbox.link('verify') })
    expect((await second.get('/auth/me')).body.emailVerified).toBe(true)
  })

  it('пользователи и роли: гостю — 401, пользователю — 403', async () => {
    const { owner, second, guest } = await people()
    expect((await guest.get('/admin/users')).status).toBe(401)
    expect((await second.get('/admin/users')).status).toBe(403)
    expect((await second.get('/admin/users')).body.detail).toBe('нужны права администратора')
    const users = (await owner.get('/admin/users')).body
    expect(users.map((u: { email: string }) => u.email)).toEqual(['owner@test.local', 'second@test.local'])
    expect(users[0]).toMatchObject({ role: 'admin', emailVerified: true, recipes: 0 })
    expect(typeof users[0].createdAt).toBe('number')
  })

  it('смена роли; последнего администратора не разжаловать', async () => {
    const { owner, second, outbox } = await people()
    const users = (await owner.get('/admin/users')).body as { id: string; email: string }[]
    const me = (await owner.get('/auth/me')).body
    expect((await owner.put(`/admin/users/${me.id}/role`, { role: 'user' })).status).toBe(409) // последний администратор
    const sid = users.find(u => u.email === 'second@test.local')?.id
    const promoted = await owner.put(`/admin/users/${sid}/role`, { role: 'admin' })
    expect(promoted.body.role).toBe('admin')
    // роль есть, а почта не подтверждена — прав нет, и последним администратором владелец остаётся
    expect((await second.get('/admin/users')).status).toBe(403)
    expect((await second.get('/auth/me')).body.role).toBe('user')
    expect((await owner.put(`/admin/users/${me.id}/role`, { role: 'user' })).status).toBe(409)
    await second.post('/auth/verify/resend')
    await second.post('/auth/verify', { token: outbox.link('verify') })
    expect((await second.get('/admin/users')).status).toBe(200)
    expect((await owner.put(`/admin/users/${sid}/role`, { role: 'god' })).status).toBe(422)
    expect((await owner.put('/admin/users/not-an-id/role', { role: 'user' })).status).toBe(404)
    // теперь администраторов двое — первого можно разжаловать
    expect((await second.put(`/admin/users/${me.id}/role`, { role: 'user' })).status).toBe(200)
  })

  it('права проверяются раньше тела: гость с кривым телом — 401, а не 422', async () => {
    const { guest } = await people()
    expect((await guest.put('/admin/users/x/role', { role: 'god' })).status).toBe(401)
    // и битый JSON не разбирается раньше проверки прав
    expect((await guest.put('/admin/users/x/role', '{"role": ', { 'content-type': 'application/json' })).status).toBe(401)
  })

  it('гость: личного не видно, создавать, «мои» и избранное — 401; опубликованное видно с автором', async () => {
    const { owner, guest } = await people()
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    expect((await guest.get('/recipes')).body).toEqual([]) // личного не видно
    expect((await guest.get(`/recipes/${rid}`)).status).toBe(404)
    expect((await guest.post('/recipes', shortRecipe)).status).toBe(401)
    expect((await guest.get('/recipes?mine=true')).status).toBe(401)

    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const listed = (await guest.get('/recipes')).body
    expect(listed.map((r: { name: string }) => r.name)).toEqual([shortRecipe.name])
    expect(listed[0].author.name).toBe('owner')
    expect(listed[0]).toMatchObject({ mine: false, visibility: 'public' })
    const meta = (await guest.get(`/recipes/${rid}`)).body.meta
    expect(meta).toMatchObject({ canEdit: false, canModerate: false })
    expect((await owner.get(`/recipes/${rid}`)).body.meta.canEdit).toBe(true)
  })

  it('чужой опубликованный рецепт: смотреть можно, править, удалять и снимать с публикации — нет', async () => {
    const { owner, second } = await people()
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect((await second.put(`/recipes/${rid}`, { ...shortRecipe, name: 'Взлом' })).status).toBe(403)
    expect((await second.delete(`/recipes/${rid}`)).status).toBe(403)
    expect((await second.put(`/recipes/${rid}/visibility`, { visibility: 'private' })).status).toBe(403)
    expect((await second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })).body.detail).toBe('это чужой рецепт')
    expect((await second.get(`/recipes/${rid}`)).status).toBe(200) // смотреть и варить по нему можно
    expect((await owner.get(`/recipes/${rid}`)).body.name).toBe(shortRecipe.name)
  })

  it('публиковать — с подтверждённой почтой; чужого личного не видит и администратор', async () => {
    const { owner, second, guest, outbox } = await people()
    const rid = (await second.post('/recipes', { ...shortRecipe, name: 'Второй' })).body.id
    const refused = await second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect(refused.status).toBe(403)
    expect(refused.body.detail).toBe('подтвердите почту, чтобы публиковать рецепты')
    expect((await owner.get(`/recipes/${rid}`)).status).toBe(404) // чужое личное не видит и администратор
    expect((await second.get('/recipes?mine=true')).body.map((r: { name: string }) => r.name)).toEqual(['Второй'])
    await second.post('/auth/verify/resend')
    await second.post('/auth/verify', { token: outbox.link('verify') })
    expect((await second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })).status).toBe(200)
    expect((await guest.get(`/recipes/${rid}`)).status).toBe(200)
  })

  it('модерация: администратор снимает с публикации и удаляет чужой опубликованный рецепт, но не правит его', async () => {
    const { owner, second, guest, outbox } = await people()
    await second.post('/auth/verify', { token: outbox.link('verify') })
    const rid = (await second.post('/recipes', shortRecipe)).body.id
    await second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })

    const meta = (await owner.get(`/recipes/${rid}`)).body.meta
    expect(meta).toMatchObject({ canModerate: true, canEdit: false })
    expect((await owner.put(`/recipes/${rid}`, shortRecipe)).status).toBe(403) // править чужое нельзя и администратору
    expect((await owner.put(`/recipes/${rid}/visibility`, { visibility: 'private' })).status).toBe(200)
    expect((await guest.get(`/recipes/${rid}`)).status).toBe(404)
    expect([403, 404]).toContain((await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })).status)

    await second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect((await owner.delete(`/recipes/${rid}`)).status).toBe(200)
    expect((await second.get(`/recipes/${rid}`)).status).toBe(404)
  })

  it('права проверяются раньше тела: гость с кривым рецептом — 401, а не 422', async () => {
    const { guest } = await people()
    expect((await guest.post('/recipes', { notes: 'без названия' })).status).toBe(401)
  })
})
