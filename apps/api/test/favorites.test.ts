// Избранное: свой и чужой опубликованный рецепт сохраняются без копии; видно только тому, кто сохранил
// (service/tests/test_favorites.py).
import { expect, it } from 'vitest'
import { describeDb, useTestDb } from './db'
import { people, shortRecipe } from './recipe'
import type { Client } from './helpers'

describeDb('избранное', () => {
  const db = useTestDb()

  /** author — с подтверждённой почтой (может публиковать), reader — пользователь, guest — гость. */
  async function setup() {
    const { owner: author, second: reader, guest, verify } = await people(db())
    await verify(reader) // читателю тоже незачем ждать письма: подтверждение ему не нужно, но и не мешает
    return { author, reader, guest }
  }

  const favorites = async (client: Client) => (await client.get('/recipes?favorites=true')).body.map((r: { name: string }) => r.name)

  it('добавить и убрать: повтор — без ошибки и без дубля; у каждого своё', async () => {
    const { author, reader } = await setup()
    const rid = (await author.post('/recipes', shortRecipe)).body.id
    await author.put(`/recipes/${rid}/visibility`, { visibility: 'public' })

    expect((await reader.get(`/recipes/${rid}`)).body.meta.favorite).toBe(false)
    expect((await reader.put(`/recipes/${rid}/favorite`)).body).toEqual({ ok: true })
    expect((await reader.put(`/recipes/${rid}/favorite`)).status).toBe(200) // повторно
    expect(await favorites(reader)).toEqual([shortRecipe.name])
    expect((await reader.get(`/recipes/${rid}`)).body.meta.favorite).toBe(true)
    expect((await reader.get('/recipes')).body.map((r: { favorite: boolean }) => r.favorite)).toEqual([true])

    expect(await favorites(author)).toEqual([]) // избранное — у каждого своё
    expect((await author.get(`/recipes/${rid}`)).body.meta.favorite).toBe(false)

    expect((await reader.delete(`/recipes/${rid}/favorite`)).body).toEqual({ ok: true })
    expect((await reader.delete(`/recipes/${rid}/favorite`)).status).toBe(200)
    expect(await favorites(reader)).toEqual([])
  })

  it('свой рецепт — тоже можно', async () => {
    const { author } = await setup()
    const rid = (await author.post('/recipes', shortRecipe)).body.id
    await author.put(`/recipes/${rid}/favorite`)
    expect(await favorites(author)).toEqual([shortRecipe.name])
  })

  it('только видимое: личное чужое — 404; снятый с публикации пропадает, опубликованный снова — возвращается', async () => {
    const { author, reader, guest } = await setup()
    const rid = (await author.post('/recipes', shortRecipe)).body.id
    expect((await reader.put(`/recipes/${rid}/favorite`)).status).toBe(404) // чужой личный рецепт не видно

    await author.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    await reader.put(`/recipes/${rid}/favorite`)
    await author.put(`/recipes/${rid}/visibility`, { visibility: 'private' })
    expect(await favorites(reader)).toEqual([]) // сняли с публикации — пропал из избранного
    await author.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect(await favorites(reader)).toEqual([shortRecipe.name]) // опубликовали снова — вернулся

    expect((await guest.put(`/recipes/${rid}/favorite`)).status).toBe(401)
    expect((await guest.delete(`/recipes/${rid}/favorite`)).status).toBe(401)
    expect((await guest.get('/recipes?favorites=true')).status).toBe(401)
    expect((await guest.get(`/recipes/${rid}`)).body.meta.favorite).toBe(false)
  })

  it('удалённый рецепт уходит из избранного', async () => {
    const { author, reader } = await setup()
    const rid = (await author.post('/recipes', shortRecipe)).body.id
    await author.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    await reader.put(`/recipes/${rid}/favorite`)
    await author.delete(`/recipes/${rid}`)
    expect(await favorites(reader)).toEqual([])
  })
})
