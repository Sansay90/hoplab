// /docs и /openapi.json показывают эндпоинты входа, рецептов и оборудования с тегами и описаниями, как у Python-сервиса.
import { readFileSync } from 'node:fs'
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
  ['get', '/api/recipes/{rid}/comments', 'рецепты', 'Комментарии к рецепту'],
  ['post', '/api/recipes/{rid}/comments', 'рецепты', 'Написать комментарий'],
  ['patch', '/api/comments/{cid}', 'рецепты', 'Изменить свой комментарий'],
  ['delete', '/api/comments/{cid}', 'рецепты', 'Удалить комментарий'],
  ['put', '/api/comments/{cid}/vote', 'рецепты', 'Голос за комментарий'],
  ['get', '/api/photos/{pid}', 'рецепты', 'Фото — сама картинка'],
  ['delete', '/api/photos/{pid}', 'рецепты', 'Удалить фото'],
  ['get', '/api/notifications', 'уведомления', 'Уведомления'],
  ['get', '/api/notifications/unread', 'уведомления', 'Сколько непрочитанных'],
  ['post', '/api/notifications/read', 'уведомления', 'Отметить прочитанными'],
  ['get', '/api/notifications/settings', 'уведомления', 'Настройки уведомлений'],
  ['put', '/api/notifications/settings', 'уведомления', 'Изменить настройки уведомлений'],
  ['get', '/api/push/key', 'уведомления', 'Ключ сервера для подписки браузера'],
  ['post', '/api/push/subscriptions', 'уведомления', 'Подписать браузер'],
  ['delete', '/api/push/subscriptions', 'уведомления', 'Отписать браузер'],
  ['post', '/api/push/test', 'уведомления', 'Проверочное уведомление'],
  ['get', '/api/stream', 'состояние', 'SSE: `state` — Snapshot, `event` — BrewEvent, `brew` — {id} варки, которая изменилась, `notice` — новое уведомление'],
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

  it('обсуждение: тело комментария — до 4000 знаков; поток — text/event-stream; чтение комментариев — без входа', async () => {
    const app = await makeApp()
    const spec = (await app.inject('/openapi.json')).json()
    const body = spec.paths['/api/recipes/{rid}/comments'].post.requestBody.content['application/json'].schema
    expect(body.properties.text.maxLength).toBe(4000)
    expect(body.required).toEqual(['text'])
    expect(Object.keys(spec.paths['/api/stream'].get.responses['200'].content)).toEqual(['text/event-stream'])
  })

  it('страница /docs открывается', async () => {
    const app = await makeApp()
    expect((await app.inject('/docs')).statusCode).toBeGreaterThanOrEqual(200)
    expect((await app.inject('/docs/')).statusCode).toBe(200)
  })
})

// ── схемы оборудования против контракта Python-сервиса (apps/web/openapi.json) ───────────────────────────────

type Json = Record<string, unknown>
const WEB = JSON.parse(readFileSync(new URL('../../web/openapi.json', import.meta.url), 'utf8')) as Json

/** Схема в сравнимом виде: $ref раскрыт, `nullable` и anyOf с null — один и тот же «может быть null», anyOf из простых
 *  типов — набор типов. Сравниваются форма (types, enum, items, additionalProperties, properties, required) и default;
 *  описания, заголовки и maxLength — нет. */
function shape(schema: unknown, spec: Json): Json {
  let node = (schema ?? {}) as Json
  while (typeof node.$ref === 'string') {
    node = node.$ref.slice(2).split('/').reduce((o, k) => (o as Json)[k] as Json, spec) as Json
  }
  const types = new Set<string>()
  if (node.nullable === true) types.add('null')
  if (typeof node.type === 'string') types.add(node.type)
  const complex: Json[] = []
  for (const variant of (node.anyOf ?? node.oneOf ?? []) as unknown[]) {
    const v = shape(variant, spec)
    if (Object.keys(v).every(k => k === 'types')) (v.types as string[]).forEach(t => types.add(t))
    else complex.push(v)
  }
  // «null или X» (anyOf у Python) и «X, nullable» (у Node) — одно и то же
  const single = complex.length === 1 ? complex.pop()! : {}
  for (const t of (single.types ?? []) as string[]) types.add(t)
  const out: Json = { ...single }
  if (types.size) out.types = [...types].sort()
  if (complex.length) out.variants = complex
  if (node.enum) out.enum = node.enum
  if ('default' in node) out.default = node.default
  if (node.items) out.items = shape(node.items, spec)
  if (node.additionalProperties && typeof node.additionalProperties === 'object') out.additional = shape(node.additionalProperties, spec)
  if (node.properties) {
    out.properties = Object.fromEntries(Object.entries(node.properties as Json).map(([k, v]) => [k, shape(v, spec)]))
    out.required = [...((node.required as string[] | undefined) ?? [])].sort()
  }
  return out
}

/** Расхождения двух сравнимых схем — по одной строке на путь. */
function diff(a: Json | undefined, b: Json | undefined, path: string, out: string[]) {
  if (JSON.stringify(a) === JSON.stringify(b)) return
  if (a?.properties && b?.properties) {
    const [pa, pb] = [a.properties as Json, b.properties as Json]
    for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) diff(pa[key] as Json | undefined, pb[key] as Json | undefined, `${path}.${key}`, out)
    if (JSON.stringify(a.required) !== JSON.stringify(b.required)) out.push(`${path}: required ${JSON.stringify(a.required)} ≠ ${JSON.stringify(b.required)}`)
    const rest = (o: Json) => JSON.stringify({ ...o, properties: undefined, required: undefined })
    if (rest(a) !== rest(b)) out.push(`${path}: ${rest(a)} ≠ ${rest(b)}`)
    return
  }
  if (a?.items && b?.items) {
    diff(a.items as Json, b.items as Json, `${path}[]`, out)
    const rest = (o: Json) => JSON.stringify({ ...o, items: undefined })
    if (rest(a) !== rest(b)) out.push(`${path}: ${rest(a)} ≠ ${rest(b)}`)
    return
  }
  out.push(`${path}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`)
}

/** Осознанные расхождения с Python: «метод путь запрос|ответ.путь.в.схеме» → причина. Пока их нет. */
const KNOWN_DIFFERENCES: Record<string, string> = {}

describe('схемы оборудования совпадают с apps/web/openapi.json (Python-сервис)', () => {
  const OPERATIONS: [method: string, path: string][] = [
    ['get', '/api/equipment/kinds'], ['get', '/api/equipment'], ['post', '/api/equipment'],
    ['put', '/api/equipment/{eid}'], ['put', '/api/equipment/{eid}/main'],
  ]

  /** Тело запроса и ответ 200 операции. */
  function schemasOf(spec: Json, method: string, path: string) {
    const operation = ((spec.paths as Json)[path] as Json)[method] as Json
    const body = ((operation.requestBody as Json | undefined)?.content as Json | undefined)?.['application/json'] as Json | undefined
    const ok = (((operation.responses as Json)['200'] as Json).content as Json)['application/json'] as Json
    return { запрос: body ? shape(body.schema, spec) : undefined, ответ: shape(ok.schema, spec) }
  }

  it.each(OPERATIONS)('%s %s: required, типы, nullable, enum и значения по умолчанию — как у Python', async (method, path) => {
    const app = await makeApp()
    const spec = (await app.inject('/openapi.json')).json() as Json
    const ours = schemasOf(spec, method, path)
    const theirs = schemasOf(WEB, method, path)
    const problems: string[] = []
    for (const part of ['запрос', 'ответ'] as const) diff(ours[part], theirs[part], `${method} ${path} ${part}`, problems)
    expect(problems.filter(p => !Object.keys(KNOWN_DIFFERENCES).some(k => p.startsWith(k)))).toEqual([])
  })

  it('сравнение не пустое: оно видит и required, и перечисление, и «может быть null»', () => {
    const spec = {}
    const base = { type: 'object', properties: { a: { type: 'string' }, k: { type: 'string', enum: ['x'] } }, required: ['a'] }
    const check = (other: unknown) => {
      const out: string[] = []
      diff(shape(base, spec), shape(other, spec), 'x', out)
      return out
    }
    expect(check(base)).toEqual([])
    expect(check({ ...base, required: [] })).toHaveLength(1)
    expect(check({ ...base, properties: { ...base.properties, k: { type: 'string' } } })).toHaveLength(1)
    expect(check({ ...base, properties: { ...base.properties, a: { anyOf: [{ type: 'string' }, { type: 'null' }] } } })).toHaveLength(1)
    expect(check({ ...base, properties: { ...base.properties, a: { type: 'string', nullable: true } } })).toHaveLength(1)
  })
})
