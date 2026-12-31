import { describe, expect, it } from 'vitest'
import { AppError, Conflict, Forbidden, Invalid, Lost, NotFound, Offline, TooMany, Unauthorized, Unsupported } from '../src/errors'
import { deref } from './contract-lib'
import { makeApp } from './helpers'

// ошибка предметной области → код ответа и тело {detail}
const cases: [string, AppError, number, string][] = [
  ['Invalid', new Invalid('неверные данные'), 400, 'неверные данные'],
  ['Unauthorized', new Unauthorized('войдите'), 401, 'войдите'],
  ['TooMany', new TooMany('слишком много попыток'), 429, 'слишком много попыток'],
  ['Forbidden', new Forbidden('нельзя'), 403, 'нельзя'],
  ['NotFound', new NotFound('нет такого'), 404, 'нет такого'],
  ['Conflict', new Conflict('нельзя в этом состоянии'), 409, 'нельзя в этом состоянии'],
  ['Unsupported', new Unsupported(), 415, 'нужна картинка JPEG, PNG или WebP'],
  ['Offline', new Offline(), 503, 'пивоварня не в сети'],
  ['Lost', new Lost(), 503, 'связь с пивоварней прервалась — команда могла выполниться, проверьте её состояние'],
  ['AppError со своим кодом', new AppError('пивоварня не ответила', 504), 504, 'пивоварня не ответила'],
]

describe('ошибки → { detail }', () => {
  it.each(cases)('%s', async (_name, error, status, detail) => {
    const app = await makeApp()
    app.get('/api/boom', () => {
      throw error
    })
    const res = await app.inject('/api/boom')
    expect(res.statusCode).toBe(status)
    expect(res.json()).toEqual({ detail })
  })

  it('непредвиденная ошибка — 500 простым текстом, как у FastAPI', async () => {
    const app = await makeApp()
    app.get('/api/boom', () => {
      throw new Error('секрет внутри')
    })
    const res = await app.inject('/api/boom')
    expect(res.statusCode).toBe(500)
    expect(res.headers['content-type']).toContain('text/plain')
    expect(res.body).toBe('Internal Server Error')
  })
})

describe('422 — формат FastAPI: { detail: [{ type, loc, msg }] }', () => {
  it('невалидное тело', async () => {
    const app = await makeApp()
    const res = await app.inject({ method: 'POST', url: '/api/echo', payload: { name: 'я', count: 1.5 } })
    expect(res.statusCode).toBe(422)
    const { detail } = res.json()
    expect(detail).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'too_small', loc: ['body', 'name'], msg: expect.any(String) }),
      expect.objectContaining({ loc: ['body', 'count'], msg: expect.any(String) }),
    ]))
    // интерфейс склеивает msg (apps/web/app/utils/api.ts): у каждой записи он непустой
    expect(detail.every((d: { msg: string }) => d.msg.length > 0)).toBe(true)
  })

  it('нет обязательного поля', async () => {
    const app = await makeApp()
    const res = await app.inject({ method: 'POST', url: '/api/echo', payload: {} })
    expect(res.statusCode).toBe(422)
    expect(res.json().detail[0]).toEqual({ type: 'missing', loc: ['body', 'name'], msg: 'Field required' }) // как у FastAPI
  })

  it('поле есть, но не того типа — не missing', async () => {
    const app = await makeApp()
    const res = await app.inject({ method: 'POST', url: '/api/echo', payload: { name: 5 } })
    expect(res.json().detail[0]).toMatchObject({ type: 'invalid_type', loc: ['body', 'name'] })
    const nul = await app.inject({ method: 'POST', url: '/api/echo', payload: { name: null } })
    expect(nul.json().detail[0]).toMatchObject({ type: 'invalid_type' })
  })

  it('OpenAPI: у маршрутов с запросом описан 422 (HTTPValidationError), у остальных — нет', async () => {
    const app = await makeApp()
    await app.ready()
    const spec = deref(app.swagger() as unknown as Record<string, unknown>) as { paths: Record<string, Record<string, { responses: Record<string, { description?: string; content?: { 'application/json': { schema: { properties: { detail: { items: { required: string[] } } } } } } }> }>> }
    const login = spec.paths['/api/auth/login']?.post?.responses['422']
    expect(login?.description).toBe('Validation Error')
    expect(login?.content?.['application/json'].schema.properties.detail.items.required).toEqual(['loc', 'msg', 'type'])
    expect(spec.paths['/api/echo']?.post?.responses['422']).toBeDefined()
    expect(spec.paths['/api/search']?.get?.responses['422']).toBeDefined()
    expect(spec.paths['/api/auth/me']?.get?.responses['422']).toBeUndefined()
    expect(spec.paths['/api/health']?.get?.responses['422']).toBeUndefined()
  })

  it('невалидный запрос (query) — loc начинается с query', async () => {
    const app = await makeApp()
    const res = await app.inject('/api/search?limit=0')
    expect(res.statusCode).toBe(422)
    expect(res.json().detail[0]).toMatchObject({ loc: ['query', 'limit'] })
  })

  it('верное тело проходит', async () => {
    const app = await makeApp()
    const res = await app.inject({ method: 'POST', url: '/api/echo', payload: { name: 'Пиво' } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ name: 'Пиво' })
  })
})

describe('паритет с FastAPI', () => {
  it('невалидный JSON — 422 json_invalid с позицией', async () => {
    const app = await makeApp()
    const res = await app.inject({
      method: 'POST', url: '/api/echo', headers: { 'content-type': 'application/json' }, payload: '{"name": }',
    })
    expect(res.statusCode).toBe(422)
    expect(res.json().detail).toEqual([{ type: 'json_invalid', loc: ['body', expect.any(Number)], msg: expect.any(String) }])
  })

  it('пустое тело при обязательном — 422 missing', async () => {
    const app = await makeApp()
    const res = await app.inject({ method: 'POST', url: '/api/echo', headers: { 'content-type': 'application/json' }, payload: '' })
    expect(res.statusCode).toBe(422)
    expect(res.json().detail[0]).toMatchObject({ type: 'missing', loc: ['body'] })
  })

  it('params → path', async () => {
    const app = await makeApp()
    const res = await app.inject('/api/item/abc')
    expect(res.statusCode).toBe(422)
    expect(res.json().detail[0]).toMatchObject({ loc: ['path', 'n'] })
  })

  it('headers → header', async () => {
    const app = await makeApp()
    const res = await app.inject('/api/needs-header')
    expect(res.statusCode).toBe(422)
    expect(res.json().detail[0]).toMatchObject({ loc: ['header', 'x-token'] })
  })
})
