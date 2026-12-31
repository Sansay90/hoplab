// buildApp(deps) собирает приложение: плагины, общий обработчик ошибок, CORS, проверка источника запросов,
// OpenAPI и разделы. Зависимости приходят аргументом — глобального состояния нет, тесты подменяют их.
import cors from '@fastify/cors'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import Fastify from 'fastify'
import type { FastifyError, FastifyRequest } from 'fastify'
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import type { Config } from './config'
import type { Deps } from './deps'
import { adminRoutes, authRoutes, brewerRoutes, installSession } from './auth'
import { discussionRoutes } from './discussion'
import { AppError } from './errors'
import { healthRoutes } from './health'
import { notificationRoutes } from './notifications'
import { pushRoutes } from './push'
import { recipeRoutes } from './recipes'
import { streamRoutes } from './streams'

export interface BuildOptions {
  /** Журнал pino: true/false или настройки; по умолчанию — уровень из настроек. */
  logger?: boolean | object
  /** Как часто пинговать поток SSE, мс; по умолчанию 15 с (в тестах — короче). */
  ssePingMs?: number
}

const SAFE_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS']
const FOREIGN_SITE = 'запрос с чужого сайта'

/** Своя страница: тот же адрес, с которого пришёл запрос, или доверенный адрес из настроек. */
function isTrusted(origin: string, request: FastifyRequest, config: Config) {
  return origin === `${request.protocol}://${request.headers.host ?? ''}` || config.trustedOrigin.test(origin)
}

/** Где ошибка — как у FastAPI: body, query, path, header. */
const PLACES: Record<string, string> = { body: 'body', querystring: 'query', params: 'path', headers: 'header' }

/** Тело 422 — как у FastAPI: { detail: [{ type, loc, msg }] }, интерфейс склеивает msg (utils/api.ts). */
function validationDetail(error: FastifyError & { validation: { keyword: string; instancePath: string; message?: string }[] }) {
  const place = PLACES[error.validationContext ?? 'body'] ?? 'body'
  return error.validation.map(issue => ({
    type: issue.keyword,
    loc: [place, ...issue.instancePath.split('/').filter(Boolean).map(part => /^\d+$/.test(part) ? Number(part) : part)],
    msg: issue.message ?? '',
  }))
}

/** Невалидный JSON — 422 json_invalid с позицией ошибки, как у FastAPI; пустое тело — «нет поля». */
function jsonProblem(error: FastifyError) {
  if (error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
    return [{ type: 'missing', loc: ['body'], msg: 'Field required' }]
  }
  if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || (error instanceof SyntaxError && error.statusCode === 400)) {
    const position = Number(/position (\d+)/.exec(error.message)?.[1] ?? 0)
    return [{ type: 'json_invalid', loc: ['body', position], msg: 'JSON decode error' }]
  }
  return undefined
}

export async function buildApp(deps: Deps, options: BuildOptions = {}) {
  const { config } = deps
  const app = Fastify({
    logger: options.logger ?? { level: config.logLevel },
    // за nginx: адрес клиента и схема (https для cookie) — из X-Forwarded-* от адресов FORWARDED_ALLOW_IPS
    trustProxy: config.trustProxy,
  }).withTypeProvider<ZodTypeProvider>()

  app.decorate('deps', deps)
  // закрытие приложения закрывает и пул базы
  app.addHook('onClose', async () => {
    await deps.db.$client.end()
  })
  // потоки SSE обрываются до закрытия сервера (preClose): иначе он ждёт их вечно
  app.addHook('preClose', () => {
    deps.events.close()
  })
  // хуки onClose идут в обратном порядке: сначала досылается очередь push (ей нужна база), затем закрывается пул
  app.addHook('onClose', async () => {
    await deps.pusher.close()
  })
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)

  // ошибки: всё отдаём как { detail }
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) return reply.code(error.status).send({ detail: error.detail })
    if (hasZodFastifySchemaValidationErrors(error)) return reply.code(422).send({ detail: validationDetail(error) })
    const json = jsonProblem(error)
    if (json) return reply.code(422).send({ detail: json })
    const status = error.statusCode ?? 500
    // встроенный отказ Fastify по размеру тела — английский текст; разделы с лимитом ставят свой (AppError)
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.code(413).send({ detail: 'тело запроса слишком большое' })
    if (status < 500) return reply.code(status).send({ detail: error.message })
    // как у FastAPI: тело — простой текст, без detail (интерфейс покажет «Сервис ответил ошибкой 500»)
    request.log.error(error)
    return reply.code(500).type('text/plain; charset=utf-8').send('Internal Server Error')
  })
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ detail: 'Not Found' }))

  // CORS — только доверенный адрес, с cookie
  await app.register(cors, {
    origin: config.trustedOrigin,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })

  // изменяющие запросы — только со своего сайта: cookie входа браузер приложит и к форме с чужой страницы (CSRF)
  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin
    if (SAFE_METHODS.includes(request.method) || !origin || isTrusted(origin, request, config)) return
    request.raw.resume() // тело отклонённого запроса не читаем, но и обрыва клиенту не устраиваем
    return reply.code(403).send({ detail: FOREIGN_SITE })
  })

  // кто спрашивает: cookie входа → request.viewer (после проверки источника запроса)
  await installSession(app, deps)

  // OpenAPI и страница документации — по тем же адресам, что у FastAPI: /docs и /openapi.json
  await app.register(swagger, {
    openapi: { info: { title: 'Hoplab', version: '0.4' } },
    transform: jsonSchemaTransform,
  })
  await app.register(swaggerUi, { routePrefix: '/docs' })
  app.get('/openapi.json', { schema: { hide: true } }, () => app.swagger())

  // разделы
  await app.register(healthRoutes, { prefix: '/api' })
  await app.register(authRoutes, { prefix: '/api' })
  await app.register(adminRoutes, { prefix: '/api' })
  await app.register(brewerRoutes, { prefix: '/api' })
  await app.register(recipeRoutes, { prefix: '/api' })
  await app.register(discussionRoutes, { prefix: '/api' })
  await app.register(notificationRoutes, { prefix: '/api' })
  await app.register(pushRoutes, { prefix: '/api' })
  await app.register(streamRoutes, { prefix: '/api', pingMs: options.ssePingMs })

  return app
}
