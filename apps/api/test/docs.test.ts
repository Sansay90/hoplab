// /docs и /openapi.json показывают эндпоинты входа, рецептов, оборудования и журнала варок с тегами и описаниями, как у Python-сервиса.
import { describe, expect, it } from 'vitest'
import { makeApp } from './helpers'

const EXPECTED: [method: string, path: string, tag: string, summary: string][] = [
  ['post', '/api/auth/register', 'вход', 'Зарегистрироваться и войти'],
  ['post', '/api/auth/login', 'вход', 'Войти'],
  ['post', '/api/auth/logout', 'вход', 'Выйти'],
  ['get', '/api/auth/me', 'вход', 'Кто вошёл'],
  ['patch', '/api/auth/me', 'вход', 'Сменить ник'],
  ['put', '/api/auth/me/avatar', 'вход', 'Поставить аватар'],
  ['delete', '/api/auth/me/avatar', 'вход', 'Убрать аватар'],
  ['post', '/api/auth/verify', 'вход', 'Подтвердить почту по ссылке из письма'],
  ['post', '/api/auth/verify/resend', 'вход', 'Прислать письмо подтверждения ещё раз'],
  ['post', '/api/auth/forgot', 'вход', 'Прислать ссылку для нового пароля'],
  ['post', '/api/auth/reset', 'вход', 'Задать новый пароль по ссылке и войти'],
  ['get', '/api/admin/users', 'администрирование', 'Пользователи'],
  ['put', '/api/admin/users/{uid}/role', 'администрирование', 'Сменить роль'],
  ['get', '/api/brewers/{nick}', 'пивовары', 'Пивовар по нику'],
  ['get', '/api/avatars/{uid}', 'пивовары', 'Аватар — сама картинка'],
  ['get', '/api/recipes', 'рецепты', 'Опубликованные рецепты и свои, недавно изменённые первыми'],
  ['get', '/api/recipes/{rid}', 'рецепты', 'Рецепт: свой или опубликованный; meta — автор и что можно тому, кто спрашивает'],
  ['post', '/api/recipes', 'рецепты', 'Создать рецепт'],
  ['put', '/api/recipes/{rid}', 'рецепты', 'Сохранить рецепт'],
  ['delete', '/api/recipes/{rid}', 'рецепты', 'Удалить рецепт'],
  ['put', '/api/recipes/{rid}/visibility', 'рецепты', 'Опубликовать или снять с публикации'],
  ['put', '/api/recipes/{rid}/favorite', 'рецепты', 'В избранное'],
  ['delete', '/api/recipes/{rid}/favorite', 'рецепты', 'Из избранного'],
  ['put', '/api/recipes/{rid}/vote', 'рецепты', 'Голос за рецепт'],
  ['get', '/api/recipes/{rid}/photos', 'рецепты', 'Фото пива по рецепту'],
  ['post', '/api/recipes/{rid}/photos', 'рецепты', 'Добавить фото пива'],
  ['get', '/api/photos/{pid}', 'рецепты', 'Фото — сама картинка'],
  ['delete', '/api/photos/{pid}', 'рецепты', 'Удалить фото'],
  ['get', '/api/equipment/kinds', 'оборудование', 'Каталог оборудования: группы, виды и их параметры'],
  ['get', '/api/equipment', 'оборудование', 'Оборудование'],
  ['post', '/api/equipment', 'оборудование', 'Добавить оборудование'],
  ['put', '/api/equipment/{eid}', 'оборудование', 'Изменить оборудование'],
  ['put', '/api/equipment/{eid}/main', 'оборудование', 'Сделать основным'],
  ['delete', '/api/equipment/{eid}', 'оборудование', 'Удалить оборудование'],
  ['get', '/api/brews', 'варки', 'Свои варки, новые первыми'],
  ['post', '/api/brews', 'варки', 'Сварить — новая партия по рецепту'],
  ['get', '/api/brews/{bid}', 'варки', 'Варка: рецепт партии, план, шаги варочного дня, записи журнала и события пивоварни'],
  ['get', '/api/brews/{bid}/readings', 'варки', 'Температура варки с пивоварни: [unix-время, °C, цель °C]'],
  ['post', '/api/brews/{bid}/finish', 'варки', 'Закончить варочный день'],
  ['delete', '/api/brews/{bid}', 'варки', 'Удалить варку'],
  ['post', '/api/brews/{bid}/entries', 'варки', 'Запись в журнал варки'],
  ['patch', '/api/brews/{bid}/entries/{eid}', 'варки', 'Изменить запись'],
  ['delete', '/api/brews/{bid}/entries/{eid}', 'варки', 'Удалить запись'],
]

describe('документация API', () => {
  it.each(EXPECTED)('%s %s', async (method, path, tag, summary) => {
    const app = await makeApp()
    const spec = (await app.inject('/openapi.json')).json()
    const op = spec.paths[path]?.[method]
    expect(op?.tags).toEqual([tag])
    expect(op?.summary).toBe(summary)
  })

  it('аватар: тело — картинки трёх типов, ответ — image/jpeg', async () => {
    const app = await makeApp()
    const spec = (await app.inject('/openapi.json')).json()
    expect(Object.keys(spec.paths['/api/auth/me/avatar'].put.requestBody.content)).toEqual(['image/jpeg', 'image/png', 'image/webp'])
    expect(Object.keys(spec.paths['/api/avatars/{uid}'].get.responses['200'].content)).toEqual(['image/jpeg'])
  })

  it('фото: тело — картинки трёх типов; флаги адреса — boolean; ответ — картинка', async () => {
    const app = await makeApp()
    const spec = (await app.inject('/openapi.json')).json()
    const upload = spec.paths['/api/recipes/{rid}/photos'].post
    expect(Object.keys(upload.requestBody.content)).toEqual(['image/jpeg', 'image/png', 'image/webp'])
    expect(upload.parameters.find((p: { name: string }) => p.name === 'credit').schema.maxLength).toBe(300)
    expect(Object.keys(spec.paths['/api/photos/{pid}'].get.responses['200'].content)).toEqual(['image/jpeg', 'image/png', 'image/webp'])
    const flags = spec.paths['/api/recipes'].get.parameters.map((p: { name: string; schema: { type: string } }) => [p.name, p.schema.type])
    expect(flags).toEqual([['mine', 'boolean'], ['favorites', 'boolean'], ['author', 'string']])
  })

  it('варки: фильтры списка — как у Python (recipe, phase, limit 1…200 по умолчанию 200)', async () => {
    const app = await makeApp()
    const spec = (await app.inject('/openapi.json')).json()
    const params = spec.paths['/api/brews'].get.parameters
    expect(params.map((p: { name: string }) => p.name)).toEqual(['recipe', 'phase', 'limit'])
    expect(params.find((p: { name: string }) => p.name === 'phase').schema.enum).toEqual(['brewday', 'fermenting', 'packaged', 'dumped'])
    expect(params.find((p: { name: string }) => p.name === 'limit').schema).toMatchObject({ minimum: 1, maximum: 200, default: 200 })
  })

  it('страница /docs открывается', async () => {
    const app = await makeApp()
    expect((await app.inject('/docs')).statusCode).toBeGreaterThanOrEqual(200)
    expect((await app.inject('/docs/')).statusCode).toBe(200)
  })
})
