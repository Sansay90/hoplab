// Рецепты через API: показатели считает сервис, видимость, каталог, копирование, голоса за рецепты
// (service/tests/test_recipes.py и по router.py / store.py / discussion.py — часть про рецепты).
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { brewEntries, brews, comments, recipeVotes, recipes, users } from '../src/db/schema'
import { getVisibleRecipe, recipeForBrew } from '../src/recipes'
import { excerpt } from '../src/recipes/service'
import { describeDb, useTestDb } from './db'
import { people, shortRecipe } from './recipe'

const pilsner = {
  ...shortRecipe,
  batch: { volume: 30, efficiency: 75 },
  fermentables: [{ name: 'Pilsner', kind: 'grain', amount: 6, ebc: 3.5, use: 'mash' }],
  yeasts: [{ name: 'W-34/70', attenuation: 80 }],
  targets: { og: 1.2, fg: 1.1, ibu: 999, ebc: 999 }, // присланное не сохраняется
}

describe('первый абзац описания', () => {
  it('до пустой строки, одной строкой; длинный — обрезан по слову с многоточием', () => {
    expect(excerpt('  Первый\nабзац  тут.\n\nВторой абзац.  ')).toBe('Первый абзац тут.')
    expect(excerpt('')).toBe('')
    expect(excerpt(null)).toBe('')
    expect(excerpt('слово '.repeat(60))).toMatch(/^(слово ){35}слово…$/)
    expect(excerpt('я'.repeat(300))).toBe(`${'я'.repeat(220)}…`)
  })
})

describeDb('рецепты', () => {
  const db = useTestDb()

  it('показатели считает сервис: присланные не сохраняются', async () => {
    const { owner } = await people(db())
    const rid = (await owner.post('/recipes', pilsner)).body.id
    const saved = (await owner.get(`/recipes/${rid}`)).body.targets
    expect(saved.og).toBeGreaterThan(1.045)
    expect(saved.og).toBeLessThan(1.05)
    expect(saved.fg).toBeLessThan(saved.og)
    expect(saved.ibu).toBeLessThan(10)
    expect(saved.ebc).toBeLessThan(10)
    expect(saved.abv).toBeGreaterThan(4.5)
    expect(saved.abv).toBeLessThan(5.5)
    const listed = (await owner.get('/recipes')).body.find((r: { id: string }) => r.id === rid)
    expect(listed.targets).toEqual(saved)
  })

  it('без объёма показателей нет, присланные тоже не берутся', async () => {
    const { owner } = await people(db())
    const rid = (await owner.post('/recipes', { ...shortRecipe, targets: { og: 1.05 } })).body.id
    expect((await owner.get(`/recipes/${rid}`)).body.targets).toEqual({ og: null, fg: null, ibu: null, ebc: null, abv: null })
  })

  it('числа ограничены: отрицательный объём и масса — 422 с путём к полю; крошечный объём — не падение', async () => {
    const { owner } = await people(db())
    const bad = await owner.post('/recipes', { ...shortRecipe, batch: { volume: -1 } })
    expect(bad.status).toBe(422)
    expect(bad.body.detail[0]).toMatchObject({ loc: ['body', 'batch', 'volume'] })
    expect((await owner.post('/recipes', { ...shortRecipe, fermentables: [{ name: 'Пилснер', amount: -5 }] })).status).toBe(422)
    const rid = (await owner.post('/recipes', { ...shortRecipe, batch: { volume: 1e-300 } })).body.id
    expect((await owner.get(`/recipes/${rid}`)).body.targets.og).toBeNull()
  })

  it('невалидный документ — 422 со списком по всем полям; без названия — тоже', async () => {
    const { owner } = await people(db())
    const res = await owner.post('/recipes', {
      name: 5, hops: [{ amount: -1 }], mash: [{ temp: 'горячо', minutes: 1.5 }],
      fermentation: [{ temp: 18, until: 'gravity' }],
    })
    expect(res.status).toBe(422)
    const places = res.body.detail.map((d: { loc: (string | number)[] }) => d.loc.join('.'))
    expect(places).toEqual(expect.arrayContaining(['body.name', 'body.hops.0.amount', 'body.mash.0.temp', 'body.mash.0.minutes']))
    expect(res.body.detail.every((d: { type: string; msg: string }) => d.type && d.msg)).toBe(true)
    expect(JSON.stringify(res.body.detail)).toContain('до плотности')
    expect((await owner.post('/recipes', { notes: 'без названия' })).status).toBe(422)
  })

  it('программа проверяется до записи: пивоварня должна её принять (400, ничего не сохранено)', async () => {
    const { owner } = await people(db())
    const refused = async (body: object) => owner.post('/recipes', { ...shortRecipe, ...body })
    expect((await refused({ boil: null })).body.detail).toBe('«Тест-хмель А» — на кипячении, а кипячения в программе нет')
    expect((await refused({ hops: [{ name: 'Хмель', use: 'boil' }] })).body.detail)
      .toBe('«Хмель»: укажите, за сколько минут до конца кипячения')
    expect((await refused({ hops: [{ name: 'Хмель', use: 'boil', minutes: 10 }] })).body.detail)
      .toBe('«Хмель» за 10 мин — кипячение длится 3 мин')
    expect((await refused({ mash: [{ temp: 120, minutes: 5 }] })).body.detail).toBe('шаг 1: температура 120 вне 20…100 °C')
    expect((await refused({ mash: Array.from({ length: 9 }, () => ({ temp: 60, minutes: 5 })) })).body.detail)
      .toBe('шагов должно быть 1…9, а не 10')
    expect((await owner.get('/recipes?mine=true')).body).toEqual([])
    // без программы — можно: черновик
    expect((await owner.post('/recipes', { name: 'Черновик' })).status).toBe(200)
  })

  it('название обязательно: пустое и из пробелов — 400 и ничего не сохранено; пробелы по краям обрезаются', async () => {
    const { owner } = await people(db())
    for (const name of ['', '   ', '\t\n']) {
      const res = await owner.post('/recipes', { ...shortRecipe, name })
      expect(res.status).toBe(400)
      expect(res.body.detail).toBe('нужно название рецепта')
    }
    expect((await owner.get('/recipes?mine=true')).body).toEqual([])
    const rid = (await owner.post('/recipes', { ...shortRecipe, name: '  Пилс  ' })).body.id
    expect((await owner.get(`/recipes/${rid}`)).body.name).toBe('Пилс')
    const put = await owner.put(`/recipes/${rid}`, { ...shortRecipe, name: ' ' })
    expect([put.status, put.body.detail]).toEqual([400, 'нужно название рецепта'])
    expect((await owner.get(`/recipes/${rid}`)).body.name).toBe('Пилс')
    // сохранённый раньше документ с пустым названием читается
    const me = (await owner.get('/auth/me')).body
    const [old] = await db().insert(recipes).values({ userId: me.id, name: '', doc: { name: '' } }).returning({ id: recipes.id })
    expect((await owner.get(`/recipes/${old?.id}`)).body.name).toBe('')
  })

  it('в базе — документ без пустых полей и без мощности ТЭНа, с версией формата; читается с полным набором полей', async () => {
    const { owner } = await people(db())
    const rid = (await owner.post('/recipes', { ...shortRecipe, heat: { watts: 1500 } })).body.id
    const [row] = await db().select().from(recipes).where(eq(recipes.id, rid))
    expect(row?.docVersion).toBe(1)
    expect(row?.name).toBe(shortRecipe.name)
    const doc = row?.doc as Record<string, unknown>
    expect(doc.mash).toEqual([
      { name: 'Пауза 1', temp: 30, minutes: 2 }, { name: 'Пауза 2', temp: 40, minutes: 2 }, { name: 'Пауза 3', temp: 50, minutes: 2 },
    ])
    expect(doc.boil).toEqual({ minutes: 3 })
    expect(doc).not.toHaveProperty('heat')
    expect(doc).not.toHaveProperty('style')
    const read = (await owner.get(`/recipes/${rid}`)).body
    expect(read.mash[0]).toEqual({ name: 'Пауза 1', temp: 30, minutes: 2, watts: null })
    expect(read).toMatchObject({ heat: null, style: null, boil: { minutes: 3, watts: null }, notes: shortRecipe.notes })
  })

  it('старый документ (без новых полей, с мощностью) читается: недостающее по умолчанию, мощность не отдаётся', async () => {
    const { owner } = await people(db())
    const me = (await owner.get('/auth/me')).body
    const [row] = await db().insert(recipes).values({
      userId: me.id, name: 'Старый', doc: { name: 'Старый', mash: [{ temp: 65, minutes: 60, watts: 2000 }], boil: { minutes: 60, watts: 2500 }, heat: { watts: 1500 } },
    }).returning({ id: recipes.id })
    const read = (await owner.get(`/recipes/${row?.id}`)).body
    expect(read).toMatchObject({ name: 'Старый', hops: [], water: { ratio: null, source: { ca: 0 }, additions: [] }, heat: null })
    expect(read.mash[0].watts).toBeNull()
    // сводка в каталоге — по документу как он хранится: нагрев своей мощностью — ещё один шаг на минуту (как у прежнего сервиса)
    expect((await owner.get('/recipes')).body[0]).toMatchObject({ name: 'Старый', steps: 3, minutes: 121 })
  })

  it('править и удалять — только автору; чужого личного нет ни для кого', async () => {
    const { owner, second, guest, verify } = await people(db())
    await verify(second)
    const rid = (await second.post('/recipes', { ...shortRecipe, name: 'Мой' })).body.id
    const first = (await second.get(`/recipes/${rid}`)).body
    expect((await second.put(`/recipes/${rid}`, { ...shortRecipe, name: 'Новое имя', notes: 'другое' })).body).toEqual({ id: rid })
    const after = (await second.get(`/recipes/${rid}`)).body
    expect(after).toMatchObject({ name: 'Новое имя', notes: 'другое' })
    expect(first.name).toBe('Мой')
    expect((await owner.put(`/recipes/${rid}`, shortRecipe)).status).toBe(404) // чужое личное — не видно и администратору
    expect((await owner.delete(`/recipes/${rid}`)).status).toBe(404)
    expect((await guest.put(`/recipes/${rid}`, shortRecipe)).status).toBe(401)
    expect((await second.put('/recipes/не-id', shortRecipe)).status).toBe(404)
    expect((await second.put(`/recipes/${rid}`, { ...shortRecipe, boil: null })).status).toBe(400)
    expect((await second.delete(`/recipes/${rid}`)).body).toEqual({ ok: true })
    expect((await second.get(`/recipes/${rid}`)).body.detail).toBe('рецепт не найден')
    expect((await second.delete(`/recipes/${rid}`)).status).toBe(404)
  })

  it('правка чужого опубликованного — 403 «сохраните себе копию»; проверка программы раньше прав', async () => {
    const { owner, second } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const refused = await second.put(`/recipes/${rid}`, shortRecipe)
    expect(refused.status).toBe(403)
    expect(refused.body.detail).toBe('это чужой рецепт — сохраните себе копию')
    expect((await second.put(`/recipes/${rid}`, { ...shortRecipe, boil: null })).status).toBe(400)
  })

  it('удаление рецепта убирает фото, избранное и голоса; партия остаётся без рецепта', async () => {
    const { owner, second } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    await second.put(`/recipes/${rid}/favorite`)
    await second.put(`/recipes/${rid}/vote`, { value: 1 })
    const me = (await second.get('/auth/me')).body
    const [brew] = await db().insert(brews).values({ userId: me.id, recipeId: rid, name: 'Варка', source: 'manual' }).returning({ id: brews.id })
    expect((await owner.delete(`/recipes/${rid}`)).status).toBe(200)
    expect((await second.get('/recipes?favorites=true')).body).toEqual([])
    expect(await db().select().from(recipeVotes)).toHaveLength(0)
    expect((await db().select().from(brews).where(eq(brews.id, brew?.id ?? '')))[0]?.recipeId).toBeNull()
  })

  it('копия: рецепт целиком под своим именем, личная; оригинал не меняется', async () => {
    const { owner, second } = await people(db())
    const rid = (await owner.post('/recipes', pilsner)).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const { meta, ...original } = (await second.get(`/recipes/${rid}`)).body
    expect(meta.canEdit).toBe(false)
    const copyId = (await second.post('/recipes', { ...original, name: `${original.name} (копия)` })).body.id
    expect(copyId).not.toBe(rid)
    const copy = (await second.get(`/recipes/${copyId}`)).body
    expect(copy).toMatchObject({ name: `${original.name} (копия)`, fermentables: original.fermentables, hops: original.hops, targets: original.targets })
    expect(copy.meta).toMatchObject({ mine: true, visibility: 'private', canEdit: true, publishedAt: null })
    expect((await owner.get(`/recipes/${rid}`)).body.name).toBe(original.name)
  })

  it('каталог: опубликованные и свои, недавно изменённые первыми; личное чужое не видно', async () => {
    const { owner, second, guest, verify } = await people(db())
    await verify(second)
    const ids: Record<string, string> = {}
    for (const [who, name] of [[owner, 'Первый'], [second, 'Второй'], [owner, 'Личный владельца'], [second, 'Личный второго']] as const) {
      ids[name] = (await who.post('/recipes', { ...shortRecipe, name })).body.id
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    await owner.put(`/recipes/${ids['Первый']}/visibility`, { visibility: 'public' })
    await second.put(`/recipes/${ids['Второй']}/visibility`, { visibility: 'public' })
    const names = async (client: typeof guest, query = '') => (await client.get(`/recipes${query}`)).body.map((r: { name: string }) => r.name)
    expect(await names(guest)).toEqual(['Второй', 'Первый'])
    expect(await names(owner)).toEqual(['Личный владельца', 'Второй', 'Первый'])
    expect(await names(owner, '?mine=true')).toEqual(['Личный владельца', 'Первый'])
    expect(await names(second, '?mine=true')).toEqual(['Личный второго', 'Второй'])
    // правка поднимает рецепт наверх
    await owner.put(`/recipes/${ids['Первый']}`, { ...shortRecipe, name: 'Первый' })
    expect(await names(guest)).toEqual(['Первый', 'Второй'])
    // булевы значения — как в запросе: true / 1 / false
    expect(await names(owner, '?mine=1')).toEqual(['Первый', 'Личный владельца'])
    expect(await names(owner, '?mine=false')).toEqual(['Первый', 'Личный владельца', 'Второй'])
    expect((await guest.get('/recipes?mine=true')).status).toBe(401)
    expect((await guest.get('/recipes?mine=true')).body.detail).toBe('войдите')
    expect((await owner.get('/recipes?mine=вдруг')).status).toBe(422)
  })

  it('карточка в каталоге: показатели, программа, описание, фото, голоса, комментарии, варки', async () => {
    const { owner, second, guest } = await people(db())
    const notes = `${'Светлый лагер. '.repeat(20)}\n\nВторой абзац.`
    const rid = (await owner.post('/recipes', {
      ...pilsner, notes, style: { code: '5D', name: 'German Pils' },
    })).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const me = (await owner.get('/auth/me')).body
    const other = (await second.get('/auth/me')).body
    await second.put(`/recipes/${rid}/vote`, { value: -1 })
    // комментарии — в таблице: у раздела обсуждения свои маршруты; удалённый не считается
    await db().insert(comments).values([
      { recipeId: rid, userId: other.id, text: 'раз' }, { recipeId: rid, userId: other.id, text: 'два' },
      { recipeId: rid, userId: other.id, text: '', deletedAt: new Date() },
    ])
    // варки: две у автора (одна разлита), одна у второго в тот же день — вместе сваренных считается по людям и дням
    const day = new Date('2026-03-01T10:00:00Z')
    const [a, b, c] = await db().insert(brews).values([
      { userId: me.id, recipeId: rid, name: 'в', source: 'manual', startedAt: day },
      { userId: me.id, recipeId: rid, name: 'в', source: 'manual', startedAt: new Date('2026-03-01T18:00:00Z') },
      { userId: other.id, recipeId: rid, name: 'в', source: 'manual', startedAt: day },
    ]).returning({ id: brews.id })
    await db().insert(brewEntries).values([
      { brewId: a?.id ?? '', kind: 'package' }, { brewId: b?.id ?? '', kind: 'package' }, { brewId: c?.id ?? '', kind: 'package' },
      { brewId: c?.id ?? '', kind: 'dumped' }, // вылитая — не сварена
    ])
    const own = (await owner.get('/recipes')).body[0]
    expect(own).toMatchObject({
      id: rid, name: pilsner.name, style: { code: '5D', name: 'German Pils' }, volume: 30, steps: 4, minutes: 9, mine: true,
      visibility: 'public', favorite: false, likes: 0, dislikes: 1, comments: 2, brews: 2, brewsTotal: 1, photos: [],
      author: { id: me.id, name: 'owner', avatar: null },
    })
    expect(own.about.startsWith('Светлый лагер. Светлый лагер.')).toBe(true)
    expect(own.about.endsWith('лагер. Светлый…')).toBe(true) // обрезано по слову, второй абзац не попал
    expect(own.about).not.toContain('Второй')
    expect(typeof own.updatedAt).toBe('number')
    expect(typeof own.publishedAt).toBe('number')
    expect(own.lastBrewedAt).toBe(new Date('2026-03-01T18:00:00Z').getTime() / 1000)
    // у другого — свои варки (в «brews» — все партии пользователя), чужие партии и гостю не видны
    const theirs = (await second.get('/recipes')).body[0]
    expect(theirs).toMatchObject({ mine: false, brews: 1, brewsTotal: 1 })
    expect((await owner.get('/recipes')).body[0].brews).toBe(2)
    expect((await guest.get('/recipes')).body[0]).toMatchObject({ brews: 0, lastBrewedAt: null, favorite: false })
  })

  it('страница рецепта: автор, голос, что можно тому, кто спрашивает', async () => {
    const { owner, second, guest } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    await second.put(`/recipes/${rid}/vote`, { value: 1 })
    const own = (await owner.get(`/recipes/${rid}`)).body.meta
    expect(own).toMatchObject({ mine: true, canEdit: true, canModerate: false, likes: 1, dislikes: 0, vote: 0, comments: 0, brewsTotal: 0 })
    expect(own.author.name).toBe('owner')
    expect(typeof own.publishedAt).toBe('number')
    expect((await second.get(`/recipes/${rid}`)).body.meta).toMatchObject({ mine: false, canEdit: false, vote: 1, favorite: false })
    expect((await guest.get(`/recipes/${rid}`)).body.meta).toMatchObject({ canEdit: false, canModerate: false, vote: 0, favorite: false })
    expect((await guest.get('/recipes/not-an-id')).status).toBe(404)
    expect((await guest.get(`/recipes/${'0'.repeat(32)}`)).status).toBe(404)
  })

  it('голоса: поставить, сменить, снять; за свой нельзя; чужого личного не видно', async () => {
    const { owner, second, guest, client } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    expect((await second.put(`/recipes/${rid}/vote`, { value: 1 })).status).toBe(404) // личный
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const third = client()
    await third.signup('third@test.local', 'password123', 'third')
    expect((await second.put(`/recipes/${rid}/vote`, { value: 1 })).body).toEqual({ likes: 1, dislikes: 0, vote: 1 })
    expect((await third.put(`/recipes/${rid}/vote`, { value: 1 })).body).toEqual({ likes: 2, dislikes: 0, vote: 1 })
    expect((await second.put(`/recipes/${rid}/vote`, { value: -1 })).body).toEqual({ likes: 1, dislikes: 1, vote: -1 }) // сменил
    expect((await third.put(`/recipes/${rid}/vote`, { value: 0 })).body).toEqual({ likes: 0, dislikes: 1, vote: 0 })
    expect((await third.put(`/recipes/${rid}/vote`, { value: 0 })).body.vote).toBe(0) // снять снятое — без ошибки
    expect((await owner.put(`/recipes/${rid}/vote`, { value: 1 })).body.detail).toBe('за свой рецепт голосовать нельзя')
    expect((await owner.put(`/recipes/${rid}/vote`, { value: 1 })).status).toBe(403)
    expect((await second.put(`/recipes/${rid}/vote`, { value: 5 })).body.detail).toBe('голос — 1, −1 или 0')
    expect((await second.put(`/recipes/${rid}/vote`, {})).status).toBe(422)
    expect((await guest.put(`/recipes/${rid}/vote`, { value: 1 })).status).toBe(401)
    expect((await guest.get('/recipes')).body[0]).toMatchObject({ likes: 0, dislikes: 1 })
    // автор сменил видимость назад — голосовать за него нельзя, голоса остаются
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'private' })
    expect((await second.put(`/recipes/${rid}/vote`, { value: 1 })).status).toBe(404)
    expect(await db().select().from(recipeVotes)).toHaveLength(1)
  })

  it('публикация: дата — при первой публикации после снятия, снять и опубликовать снова', async () => {
    const { owner } = await people(db())
    const rid = (await owner.post('/recipes', shortRecipe)).body.id
    expect((await owner.get(`/recipes/${rid}`)).body.meta.publishedAt).toBeNull()
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    const first = (await owner.get(`/recipes/${rid}`)).body.meta.publishedAt
    expect(first).toBeGreaterThan(0)
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' }) // повторно — дата не меняется
    expect((await owner.get(`/recipes/${rid}`)).body.meta.publishedAt).toBe(first)
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'private' })
    expect((await owner.put(`/recipes/${rid}/visibility`, { visibility: 'секрет' })).status).toBe(422)
  })

  it('для других разделов: видимый рецепт и рецепт для варки', async () => {
    const { app, owner, second } = await people(db())
    const rid = (await owner.post('/recipes', { ...shortRecipe, name: 'Для варки' })).body.id
    const rows = await db().select().from(users)
    const viewer = (email: string) => ({ ...rows.find(u => u.email === email)!, hasAvatar: false })
    const [ownerAccount, secondAccount] = [viewer('owner@test.local'), viewer('second@test.local')]
    const record = await getVisibleRecipe(app.deps, ownerAccount, rid)
    expect(record).toMatchObject({ id: rid, userId: ownerAccount.id, name: 'Для варки', visibility: 'private' })
    expect(record.doc.mash[0]).toEqual({ name: 'Пауза 1', temp: 30, minutes: 2, watts: null })
    await expect(getVisibleRecipe(app.deps, secondAccount, rid)).rejects.toMatchObject({ status: 404, detail: 'рецепт не найден' })
    await expect(getVisibleRecipe(app.deps, null, 'мусор')).rejects.toMatchObject({ status: 404 })
    await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
    expect(await recipeForBrew(app.deps, secondAccount, rid)).toMatchObject({ id: rid, name: 'Для варки' })
    await expect(second.get('/recipes')).resolves.toBeTruthy()
  })
})
