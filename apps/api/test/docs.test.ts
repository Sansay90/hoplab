// /docs и /openapi.json показывают эндпоинты входа и оборудования с тегами и описаниями, как у Python-сервиса.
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
  ['get', '/api/equipment/kinds', 'оборудование', 'Каталог оборудования: группы, виды и их параметры'],
  ['get', '/api/equipment', 'оборудование', 'Оборудование'],
  ['post', '/api/equipment', 'оборудование', 'Добавить оборудование'],
  ['put', '/api/equipment/{eid}', 'оборудование', 'Изменить оборудование'],
  ['put', '/api/equipment/{eid}/main', 'оборудование', 'Сделать основным'],
  ['delete', '/api/equipment/{eid}', 'оборудование', 'Удалить оборудование'],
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

  it('страница /docs открывается', async () => {
    const app = await makeApp()
    expect((await app.inject('/docs')).statusCode).toBeGreaterThanOrEqual(200)
    expect((await app.inject('/docs/')).statusCode).toBe(200)
  })
})
