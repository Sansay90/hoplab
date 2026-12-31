// HTTP раздела: вход, профиль, администратор, страница пивовара и аватар (service/app/auth/router.py, admin.py, brewers.py).
import type { FastifyRequest } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { AppError, Unauthorized } from '../errors'
import { AVATAR_MAX_BYTES } from './avatar'
import {
  adminUserSchema, brewerSchema, credentialsSchema, emailSchema, meSchema, nameSchema, nickParams, okSchema, registerSchema,
  resetSchema, roleBodySchema, tokenSchema, uidParams,
} from './schemas'
import * as service from './service'
import type { Account } from './service'
import { SESSION_COOKIE, clearSessionCookie, requireAdmin, requireUser, setSessionCookie } from './session'

const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const TOO_BIG = `картинка больше ${AVATAR_MAX_BYTES / 1024 / 1024} МБ`

const sourceOf = (request: FastifyRequest): service.Source => ({
  ip: request.ip,
  userAgent: request.headers['user-agent'],
  origin: request.headers.origin,
  base: `${request.protocol}://${request.headers.host ?? ''}`,
})

/** Вошедший: хук requireUser уже отсёк гостей. */
function viewerOf(request: FastifyRequest): Account {
  if (request.viewer === null) throw new Unauthorized('войдите')
  return request.viewer
}

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.post('/auth/register', {
    schema: {
      tags: ['вход'],
      summary: 'Зарегистрироваться и войти',
      description: 'Письмо со ссылкой подтверждения почты уходит сразу; входить можно и до подтверждения.',
      body: registerSchema,
      response: { 200: meSchema },
    },
  }, async (request, reply) => {
    const { user, token } = await service.register(deps, request.body, sourceOf(request))
    setSessionCookie(request, reply, token)
    return service.toMe(user)
  })

  app.post('/auth/login', {
    schema: { tags: ['вход'], summary: 'Войти', body: credentialsSchema, response: { 200: meSchema } },
  }, async (request, reply) => {
    const { user, token } = await service.login(deps, request.body, sourceOf(request))
    setSessionCookie(request, reply, token)
    return service.toMe(user)
  })

  app.post('/auth/logout', {
    schema: { tags: ['вход'], summary: 'Выйти', response: { 200: okSchema } },
  }, async (request, reply) => {
    await service.logout(deps, request.cookies[SESSION_COOKIE])
    clearSessionCookie(reply)
    return { ok: true }
  })

  app.get('/auth/me', {
    onRequest: requireUser,
    schema: { tags: ['вход'], summary: 'Кто вошёл', response: { 200: meSchema } },
  }, request => service.toMe(viewerOf(request)))

  app.patch('/auth/me', {
    onRequest: requireUser,
    schema: {
      tags: ['вход'],
      summary: 'Сменить ник',
      description: 'Ник уникален без учёта регистра и «е/ё»; занят или не по правилам — 400.',
      body: nameSchema,
      response: { 200: meSchema },
    },
  }, async request => service.toMe(await service.setName(deps, viewerOf(request), request.body.name)))

  app.delete('/auth/me/avatar', {
    onRequest: requireUser,
    schema: { tags: ['вход'], summary: 'Убрать аватар', response: { 200: meSchema } },
  }, async request => service.toMe(await service.removeAvatar(deps, viewerOf(request))))

  // тело — сама картинка: свой разбор, любой Content-Type (тип проверяется по сигнатуре файла, а не по заголовку)
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers() // и JSON, и text/plain здесь — тоже просто байты картинки
    scope.addContentTypeParser('*', (request, payload, done) => {
      let finished = false
      const finish = (error: Error | null, body?: Buffer) => {
        if (finished) return
        finished = true
        if (error) request.raw.resume() // остаток тела не читаем, но и обрыва клиенту не устраиваем
        done(error, body)
      }
      if (Number(request.headers['content-length'] ?? 0) > AVATAR_MAX_BYTES) return finish(new AppError(TOO_BIG, 413))
      const chunks: Buffer[] = []
      let size = 0
      payload.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > AVATAR_MAX_BYTES) finish(new AppError(TOO_BIG, 413))
        else chunks.push(chunk)
      })
      payload.on('end', () => finish(null, Buffer.concat(chunks)))
      payload.on('error', (error: Error) => finish(error))
    })

    scope.put('/auth/me/avatar', {
      onRequest: requireUser,
      schema: {
        tags: ['вход'],
        summary: 'Поставить аватар',
        description: 'Тело — сама картинка, JPEG, PNG или WebP, до 5 МБ; сервис обрежет её до квадрата 256 px.',
        consumes: AVATAR_TYPES,
        body: z.custom<Buffer>(value => Buffer.isBuffer(value)).meta({ type: 'string', format: 'binary' }).optional(),
        response: { 200: meSchema },
      },
    }, async (request) => {
      const image: unknown = request.body
      return service.toMe(await service.setAvatar(deps, viewerOf(request), Buffer.isBuffer(image) ? image : Buffer.alloc(0)))
    })
  })

  app.post('/auth/verify', {
    schema: { tags: ['вход'], summary: 'Подтвердить почту по ссылке из письма', body: tokenSchema, response: { 200: meSchema } },
  }, async request => service.toMe(await service.verifyEmail(deps, request.body.token)))

  app.post('/auth/verify/resend', {
    onRequest: requireUser,
    schema: { tags: ['вход'], summary: 'Прислать письмо подтверждения ещё раз', response: { 200: okSchema } },
  }, async (request) => {
    await service.resendVerify(deps, viewerOf(request), sourceOf(request))
    return { ok: true }
  })

  app.post('/auth/forgot', {
    schema: {
      tags: ['вход'],
      summary: 'Прислать ссылку для нового пароля',
      description: 'Отвечает одинаково, есть такая почта или нет.',
      body: emailSchema,
      response: { 200: okSchema },
    },
  }, async (request) => {
    await service.forgot(deps, request.body.email, sourceOf(request))
    return { ok: true }
  })

  app.post('/auth/reset', {
    schema: {
      tags: ['вход'],
      summary: 'Задать новый пароль по ссылке и войти',
      description: 'Прежние входы на всех устройствах закрываются.',
      body: resetSchema,
      response: { 200: meSchema },
    },
  }, async (request, reply) => {
    const { user, token } = await service.resetPassword(deps, request.body, sourceOf(request))
    setSessionCookie(request, reply, token)
    return service.toMe(user)
  })
}

export const adminRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/admin/users', {
    onRequest: requireAdmin,
    schema: { tags: ['администрирование'], summary: 'Пользователи', response: { 200: z.array(adminUserSchema) } },
  }, request => service.listUsers(deps, request.viewer))

  app.put('/admin/users/:uid/role', {
    onRequest: requireAdmin,
    schema: {
      tags: ['администрирование'],
      summary: 'Сменить роль',
      params: uidParams,
      body: roleBodySchema,
      response: { 200: adminUserSchema },
    },
  }, request => service.setRole(deps, request.viewer, request.params.uid, request.body.role))
}

export const brewerRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/brewers/:nick', {
    schema: {
      tags: ['пивовары'],
      summary: 'Пивовар по нику',
      description: 'Его опубликованные рецепты — GET /api/recipes?author={nick}.',
      params: nickParams,
      response: { 200: brewerSchema },
    },
  }, request => service.brewer(deps, request.params.nick))

  app.get('/avatars/:uid', {
    config: { session: false }, // публичная картинка с вечным кешем: ни сессии, ни Set-Cookie
    schema: {
      tags: ['пивовары'],
      summary: 'Аватар — сама картинка',
      description: 'Адрес с ?v= берётся из ответа сервиса: у нового аватара новая версия, поэтому кеш вечный.',
      params: uidParams,
      response: { 200: { description: 'JPEG 256×256', content: { 'image/jpeg': { schema: z.custom<Buffer>().meta({ type: 'string', format: 'binary' }) } } } },
    },
  }, async (request, reply) => {
    const image = await service.avatarImage(deps, request.params.uid)
    return reply
      .type('image/jpeg')
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .send(image)
  })
}
