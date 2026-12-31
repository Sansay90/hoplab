// Фото пива: тип по сигнатуре, превью; загрузка, показ и права — через API (service/tests/test_photos.py и по router.py,
// store.py: предел 10 МБ, автор снимка, заголовки, модерация).
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { Unsupported } from '../src/errors'
import { imageType, preparePhoto, THUMB_SIDE } from '../src/photos'
import { recipePhotos } from '../src/db/schema'
import { describeDb, useTestDb } from './db'
import { people, picture, shortRecipe, upload } from './recipe'

describe('картинка: тип и превью', () => {
  it('тип — по сигнатуре файла', async () => {
    expect(imageType(await picture())).toBe('image/png')
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x72, 0x65, 0x73, 0x74]))).toBe('image/jpeg')
    expect(imageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp')
    expect(imageType(Buffer.from('<svg/>'))).toBeNull()
    expect(imageType(Buffer.alloc(0))).toBeNull()
  })

  it('превью — JPEG до 480 px по большей стороне; маленькую не увеличивает', async () => {
    const { kind, thumb } = await preparePhoto(await picture())
    expect(kind).toBe('image/png')
    const meta = await sharp(thumb).metadata()
    expect(meta.format).toBe('jpeg')
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(THUMB_SIDE)
    expect(meta.width).toBe(480)
    expect(meta.height).toBe(320)
    const small = await sharp((await preparePhoto(await picture(200, 100, 'webp'))).thumb).metadata()
    expect([small.width, small.height]).toEqual([200, 100])
  })

  it('не картинка и битая картинка — Unsupported', async () => {
    await expect(preparePhoto(Buffer.from('not an image'))).rejects.toBeInstanceOf(Unsupported)
    await expect(preparePhoto(Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n'), Buffer.from(' broken')]))).rejects.toBeInstanceOf(Unsupported)
  })
})

describeDb('фото рецепта', () => {
  const db = useTestDb()

  it('загрузка и права: не картинка — 415; чужому и гостю личный рецепт и его фото не видны', async () => {
    const { owner, second, guest } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    expect((await upload(owner, rid, Buffer.from('not an image'))).status).toBe(415)
    expect((await upload(owner, rid, Buffer.from('not an image'))).body.detail).toBe('нужна картинка JPEG, PNG или WebP')
    const added = await upload(owner, rid, await picture())
    expect(added.status).toBe(200)
    const photos = (await owner.get(`/recipes/${rid}/photos`)).body
    expect(photos).toEqual([{ id: added.body.id, credit: null, createdAt: expect.any(Number) }])
    expect((await guest.get(`/recipes/${rid}/photos`)).status).toBe(404) // рецепт личный — и фото не видно
    expect((await guest.get(`/photos/${photos[0].id}`)).status).toBe(404)
    expect((await upload(second, rid, await picture())).status).toBe(404)
    expect((await second.delete(`/photos/${photos[0].id}`)).status).toBe(404)
    expect((await guest.post(`/recipes/${rid}/photos`, await picture(), { 'content-type': 'image/png' })).status).toBe(401)
    expect((await owner.delete(`/photos/${photos[0].id}`)).body).toEqual({ ok: true })
    expect((await owner.get(`/recipes/${rid}/photos`)).body).toEqual([])
    expect((await owner.delete(`/photos/${photos[0].id}`)).status).toBe(404)
  })

  it('к чужому опубликованному рецепту фото не добавить (403); без картинки в теле — 415', async () => {
    const { owner, second } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const refused = await upload(second, rid, await picture())
    expect(refused.status).toBe(403)
    expect(refused.body.detail).toBe('добавить фото можно только к своему рецепту')
    expect((await owner.post(`/recipes/${rid}/photos`, undefined, { 'content-type': 'image/png' })).status).toBe(415)
    expect((await owner.post('/recipes/не-id/photos', await picture(), { 'content-type': 'image/png' })).status).toBe(404)
  })

  it('картинка и превью: тип по сигнатуре, заголовки кеша, автор снимка', async () => {
    const { owner, guest } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    const original = await picture(1200, 800, 'jpeg')
    // Content-Type врёт — тип берётся по файлу
    const added = await upload(owner, rid, original, 'text/plain', `?credit=${encodeURIComponent('Иван, CC BY 4.0')}`)
    expect(added.status).toBe(200)
    expect(added.body.credit).toBe('Иван, CC BY 4.0')
    const pid = added.body.id
    const full = await owner.get(`/photos/${pid}`)
    expect(full.status).toBe(200)
    expect(full.headers['content-type']).toBe('image/jpeg')
    expect(full.headers['cache-control']).toBe('private, max-age=31536000, immutable')
    expect(full.headers['x-content-type-options']).toBe('nosniff')
    expect(full.raw.equals(original)).toBe(true) // снимок хранится как загружен
    const thumb = await owner.get(`/photos/${pid}?thumb=true`)
    expect(thumb.headers['content-type']).toBe('image/jpeg')
    expect(thumb.raw.equals(original)).toBe(false)
    expect((await sharp(thumb.raw).metadata()).width).toBe(480)
    expect((await owner.get(`/photos/${pid}?thumb=false`)).raw.equals(original)).toBe(true)
    expect((await owner.get('/photos/не-id')).status).toBe(404)
    expect((await owner.get('/photos/не-id')).body.detail).toBe('фото не найдено')
    // опубликовали — фото видит и гость; превью без картинки у старых фото — полный снимок
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect((await guest.get(`/photos/${pid}`)).status).toBe(200)
    await db().update(recipePhotos).set({ thumb: null }).where(eq(recipePhotos.id, pid))
    expect((await guest.get(`/photos/${pid}?thumb=true`)).raw.equals(original)).toBe(true)
    // в каталоге — id фото, старые первыми
    const second = await upload(owner, rid, await picture(300, 300, 'webp'), 'image/webp')
    expect((await guest.get('/recipes')).body[0].photos).toEqual([pid, second.body.id])
    expect((await guest.get(`/recipes/${rid}/photos`)).body.map((p: { id: string }) => p.id)).toEqual([pid, second.body.id])
  })

  it('больше 10 МБ — 413 «фото больше 10 МБ» ещё при чтении тела; у границы — берётся', async () => {
    const { owner } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    const big = await upload(owner, rid, Buffer.alloc(10 * 1024 * 1024 + 1, 1))
    expect(big.status).toBe(413)
    expect(big.body.detail).toBe('фото больше 10 МБ')
    // тело без Content-Length: счёт по ходу чтения
    const streamed = await owner.request('POST', `/recipes/${rid}/photos`, Buffer.alloc(10 * 1024 * 1024 + 1, 1), { 'content-type': 'image/png', 'transfer-encoding': 'chunked' })
    expect(streamed.status).toBe(413)
    expect((await upload(owner, rid, Buffer.alloc(10 * 1024 * 1024, 1))).status).toBe(415) // влезло в предел — но это не картинка
    expect((await owner.get(`/recipes/${rid}/photos`)).body).toEqual([])
  })

  it('не больше 12 фото у рецепта: тринадцатое — 409', async () => {
    const { owner } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    const image = await picture(40, 30)
    for (let i = 0; i < 12; i++) expect((await upload(owner, rid, image)).status).toBe(200)
    const over = await upload(owner, rid, image)
    expect(over.status).toBe(409)
    expect(over.body.detail).toBe('у рецепта уже 12 фото')
    const [first] = (await owner.get(`/recipes/${rid}/photos`)).body
    await owner.delete(`/photos/${first.id}`)
    expect((await upload(owner, rid, image)).status).toBe(200) // место освободилось
  })

  it('модерация: администратор убирает фото чужого опубликованного рецепта, не личного', async () => {
    const { owner, second, verify } = await people(db())
    await verify(second)
    const rid = (await second.post('/recipes', shortRecipe)).body.id
    const pid = (await upload(second, rid, await picture(60, 40))).body.id
    expect((await owner.delete(`/photos/${pid}`)).status).toBe(404) // личный — не виден и администратору
    await second.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect((await owner.post(`/recipes/${rid}/photos`, await picture(60, 40), { 'content-type': 'image/png' })).status).toBe(403)
    expect((await owner.delete(`/photos/${pid}`)).body).toEqual({ ok: true })
    expect((await second.get(`/recipes/${rid}/photos`)).body).toEqual([])
  })

  it('пользователь без прав не убирает чужое опубликованное фото', async () => {
    const { owner, second, client } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    const pid = (await upload(owner, rid, await picture(60, 40))).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const refused = await second.delete(`/photos/${pid}`)
    expect(refused.status).toBe(403)
    expect(refused.body.detail).toBe('удалить можно только фото своего рецепта')
    expect((await client().delete(`/photos/${pid}`)).status).toBe(401)
  })

  it('огромная картинка: PNG на 42 Мпкс — отказ, большой JPEG берётся', async () => {
    const { owner } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    const make = (format: 'png' | 'jpeg') =>
      sharp({ create: { width: 7000, height: 6000, channels: 3, background: '#000' } })[format]().toBuffer()
    expect((await upload(owner, rid, await make('png'))).status).toBe(415)
    expect((await upload(owner, rid, await make('jpeg'), 'image/jpeg')).status).toBe(200)
  }, 60_000)
})
