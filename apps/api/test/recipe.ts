// Заготовки рецептов для тестов раздела (service/tests/data/recipe_short.json и помощники service/tests/conftest.py).
import sharp from 'sharp'
import type { TestApp } from './helpers'
import { createClient, createOutbox, createPushOutbox, makeApp } from './helpers'
import type { Client } from './helpers'
import type { Db } from '../src/db'

/** Короткая программа: три паузы по 2 мин и кипячение 3 мин с закладками за 2 и за 1 мин. */
export const shortRecipe = {
  name: 'Тест: паузы по 2 мин',
  batch: {},
  targets: {},
  fermentables: [],
  hops: [
    { use: 'boil', name: 'Тест-хмель А', amount: 10.0, minutes: 2 },
    { use: 'boil', name: 'Тест-хмель Б', amount: 5.0, minutes: 1 },
  ],
  miscs: [],
  yeasts: [],
  water: { source: {}, additions: [] },
  mash: [
    { name: 'Пауза 1', temp: 30.0, watts: 2500, minutes: 2 },
    { name: 'Пауза 2', temp: 40.0, watts: 1500, minutes: 2 },
    { name: 'Пауза 3', temp: 50.0, watts: 1000, minutes: 2 },
  ],
  boil: { watts: 2500, minutes: 3 },
  fermentation: [],
  notes: 'Короткая программа для проверки на воде: подсказки, шаги, закладки, конец программы.',
}

/** Картинка заданного размера; формат — png, jpeg или webp. */
export const picture = (width = 1200, height = 800, format: 'png' | 'jpeg' | 'webp' = 'png') =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } } }).toFormat(format).toBuffer()

/** Загрузка фото: тело — сама картинка, тип — заголовком. */
export const upload = (client: Client, rid: string, data: Buffer, type = 'image/png', query = '') =>
  client.post(`/recipes/${rid}/photos${query}`, data, { 'content-type': type })

/** Опубликованный рецепт: создаёт owner (почта подтверждена) и публикует → id. */
export async function publishedRecipe(owner: Client) {
  const rid = (await owner.post('/recipes', shortRecipe)).body.id as string
  await owner.put(`/recipes/${rid}/visibility`, { visibility: 'public' })
  return rid
}

/** Люди и приложение: owner — администратор с подтверждённой почтой, second — пользователь без подтверждения,
 *  guest — гость. Ящик писем и своя база — как в тестах роли. */
export async function people(db: Db, extra: Parameters<typeof makeApp>[2] = {}, options: Parameters<typeof makeApp>[3] = {}) {
  const outbox = createOutbox()
  const push = createPushOutbox()
  const app: TestApp = await makeApp({}, db, { mailer: outbox.mailer, pusher: push.pusher, ...extra }, options)
  const [owner, second, guest] = [createClient(app), createClient(app), createClient(app)]
  await owner.signup('owner@test.local', 'password123', 'owner')
  await owner.post('/auth/verify', { token: outbox.link('verify') })
  await second.signup('second@test.local', 'password123', 'second')
  const verify = async (client: Client) => {
    await client.post('/auth/verify/resend')
    await client.post('/auth/verify', { token: outbox.link('verify') })
  }
  return { app, outbox, pushes: push.sent, owner, second, guest, verify, client: () => createClient(app) }
}
