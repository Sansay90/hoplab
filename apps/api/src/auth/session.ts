// Кто спрашивает: cookie `hoplab_session` → request.viewer (пользователь или null — гость). Сессию продлили —
// продлеваем и cookie, иначе браузер выбросит её через SESSION_DAYS после входа, хотя человек заходит каждый день.
// Хуки маршрута requireUser / requireAdmin ставятся в onRequest — до проверки тела, как зависимости у FastAPI.
import cookie from '@fastify/cookie'
import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestAsyncHookHandler } from 'fastify'
import { isAdmin } from '../access'
import type { Deps } from '../deps'
import { Forbidden, Unauthorized } from '../errors'
import type { Account } from './queries'
import { lookupSession } from './service'
import { DAY_MS, SESSION_DAYS } from './tokens'

export const SESSION_COOKIE = 'hoplab_session'

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * `config: { session: false }` у маршрута — «маршрут без сессии»: cookie не читается, сессия не продлевается,
     * Set-Cookie не ставится, viewer всегда null. Для публичных картинок, которые кеширует браузер и общий кеш.
     */
    session?: boolean
  }
  interface FastifyRequest {
    /** Вошедший пользователь или null — гость. */
    viewer: Account | null
  }
}

export function setSessionCookie(request: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    maxAge: SESSION_DAYS * DAY_MS / 1000,
    httpOnly: true,
    sameSite: 'lax',
    secure: request.protocol === 'https', // за nginx — по X-Forwarded-Proto (trustProxy)
    path: '/',
  })
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' })
}

/** Cookie и request.viewer для всего приложения: вызывается из buildApp до регистрации разделов. */
export async function installSession(app: FastifyInstance, deps: Pick<Deps, 'db'>) {
  await app.register(cookie)
  app.decorateRequest('viewer', null)
  app.addHook('onRequest', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE]
    if (!token || request.method === 'OPTIONS' || request.routeOptions.config.session === false) return
    const { user, renewed } = await lookupSession(deps, token)
    request.viewer = user
    if (renewed) setSessionCookie(request, reply, token)
  })
}

/** Вошедший: хук requireUser уже отсёк гостей — сюда гость не доходит (а если дошёл, это 401, не 500). */
export function viewerOf(request: FastifyRequest): Account {
  if (request.viewer === null) throw new Unauthorized('войдите')
  return request.viewer
}

export const requireUser: onRequestAsyncHookHandler = async (request) => {
  if (request.viewer === null) throw new Unauthorized('войдите')
}

export const requireAdmin: onRequestAsyncHookHandler = async (request) => {
  if (request.viewer === null) throw new Unauthorized('войдите')
  if (!isAdmin(request.viewer)) throw new Forbidden('нужны права администратора')
}
