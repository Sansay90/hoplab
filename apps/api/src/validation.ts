// Проверка запросов: ошибки — как у FastAPI (422 со списком { type, loc, msg }) и их описание в OpenAPI.
import type { FastifyInstance, FastifySchemaCompiler, FastifySchemaValidationError } from 'fastify'
import { validatorCompiler } from 'fastify-type-provider-zod'
import { z } from 'zod'

/** Тело 422: HTTPValidationError из контракта FastAPI. Подключается к маршрутам с запросом сама (declareValidationResponse). */
const validationItemSchema = z.object({
  loc: z.array(z.union([z.string(), z.int()])),
  msg: z.string(),
  type: z.string(),
  input: z.unknown().optional(),
  ctx: z.unknown().meta({ type: 'object' }).optional(),
}).meta({ id: 'ValidationError' })

const validationErrorSchema = z.object({ detail: z.array(validationItemSchema).optional() })
  .meta({ id: 'HTTPValidationError' })

const indexOf = (part: string) => /^\d+$/.test(part) ? Number(part) : part

/** Значение по пути из instancePath ('/a/0/b'); undefined — ключа нет. */
function valueAt(data: unknown, instancePath: string) {
  let value = data
  for (const part of instancePath.split('/').filter(Boolean)) {
    if (typeof value !== 'object' || value === null) return undefined
    value = (value as Record<string, unknown>)[part]
  }
  return value
}

/**
 * Проверка по zod-схеме маршрута. Отличие от стандартной: отсутствующее обязательное поле — type `missing`,
 * msg `Field required` (у zod это invalid_type «received undefined»), как у FastAPI.
 */
export const requestValidator: FastifySchemaCompiler<z.ZodType> = (routeSchema) => {
  const validate = validatorCompiler(routeSchema)
  return (data) => {
    const result = validate(data)
    if (typeof result !== 'object' || !('error' in result) || !Array.isArray(result.error)) return result
    // spread переносит и служебный символ zod-ошибки: общий обработчик по нему узнаёт 422
    const error = result.error.map((issue: FastifySchemaValidationError) =>
      issue.keyword === 'invalid_type' && valueAt(data, issue.instancePath) === undefined
        ? { ...issue, keyword: 'missing', message: 'Field required' }
        : issue)
    return { error }
  }
}

/** Часть запроса, где ошибка, — как у FastAPI: body, query, path, header. */
const PLACES: Record<string, string> = { body: 'body', querystring: 'query', params: 'path', headers: 'header' }

export function validationDetail(error: { validationContext?: string; validation: { keyword: string; instancePath: string; message?: string }[] }) {
  const place = PLACES[error.validationContext ?? 'body'] ?? 'body'
  return error.validation.map(issue => ({
    type: issue.keyword,
    loc: [place, ...issue.instancePath.split('/').filter(Boolean).map(indexOf)],
    msg: issue.message ?? '',
  }))
}

/** Маршрутам с телом, query, path или заголовками добавляет в OpenAPI ответ 422 (где он не описан). Вызывать до регистрации разделов. */
export function declareValidationResponse(app: FastifyInstance) {
  app.addHook('onRoute', (route) => {
    const { schema } = route
    if (!schema || schema.hide) return
    // тело-картинка (consumes) разбирается своим кодом и 422 не даёт — как у FastAPI, где такое тело не описано схемой
    if (!((schema.body && !schema.consumes) || schema.querystring || schema.params || schema.headers)) return
    const response = (schema.response ?? {}) as Record<string, unknown>
    if (422 in response) return
    route.schema = { ...schema, response: { ...response, 422: { description: 'Validation Error', content: { 'application/json': { schema: validationErrorSchema } } } } }
  })
}
