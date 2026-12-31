// HTTP раздела: подписка браузеров на Web Push (service/app/push/router.py). Все эндпоинты — для вошедших; без ключа
// VAPID на сервере — 503 (проверяется до разбора тела, как зависимость у FastAPI).
import type { FastifyRequest, onRequestAsyncHookHandler } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { requireUser } from '../auth'
import type { Viewer } from '../auth'
import { Unauthorized } from '../errors'
import { okSchema, pushEndpointBody, pushKeySchema, pushSubscriptionBody, pushTestSchema } from './schemas'
import * as service from './service'

const TAG = 'уведомления'

function userOf(request: FastifyRequest): Viewer {
  if (request.viewer === null) throw new Unauthorized('войдите')
  return request.viewer
}

export const pushRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app
  const needPush: onRequestAsyncHookHandler = async () => {
    service.publicKey(deps)
  }
  const onRequest = [requireUser, needPush]

  app.get('/push/key', {
    onRequest,
    schema: { tags: [TAG], summary: 'Ключ сервера для подписки браузера', response: { 200: pushKeySchema } },
  }, () => service.publicKey(deps))

  app.post('/push/subscriptions', {
    onRequest,
    schema: { tags: [TAG], summary: 'Подписать браузер', body: pushSubscriptionBody, response: { 200: okSchema } },
  }, async (request) => {
    await service.subscribe(deps, userOf(request), request.body)
    return { ok: true }
  })

  app.delete('/push/subscriptions', {
    onRequest,
    schema: { tags: [TAG], summary: 'Отписать браузер', body: pushEndpointBody, response: { 200: okSchema } },
  }, async (request) => {
    await service.unsubscribe(deps, userOf(request), request.body.endpoint)
    return { ok: true }
  })

  app.post('/push/test', {
    onRequest,
    schema: { tags: [TAG], summary: 'Проверочное уведомление', response: { 200: pushTestSchema } },
  }, request => service.sendTest(deps, userOf(request)))
}
