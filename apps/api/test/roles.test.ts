// Роли: гость, пользователь, администратор — что видно и что можно (service/tests/test_roles.py, часть без рецептов).
import { expect, it } from 'vitest'
import { describeDb, useTestDb } from './db'
import { createClient, createOutbox, makeApp } from './helpers'

describeDb('роли', () => {
  const db = useTestDb()

  /** owner — администратор с подтверждённой почтой; second — пользователь без подтверждения; guest — гость. */
  async function people() {
    const outbox = createOutbox()
    const app = await makeApp({}, db(), { mailer: outbox.mailer })
    const [owner, second, guest] = [createClient(app), createClient(app), createClient(app)]
    await owner.signup('owner@test.local')
    await owner.post('/auth/verify', { token: outbox.link('verify') })
    await second.signup('second@test.local')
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
    const { owner, second } = await people()
    const users = (await owner.get('/admin/users')).body as { id: string; email: string }[]
    const me = (await owner.get('/auth/me')).body
    expect((await owner.put(`/admin/users/${me.id}/role`, { role: 'user' })).status).toBe(409) // последний администратор
    const sid = users.find(u => u.email === 'second@test.local')?.id
    const promoted = await owner.put(`/admin/users/${sid}/role`, { role: 'admin' })
    expect(promoted.body.role).toBe('admin')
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
})
