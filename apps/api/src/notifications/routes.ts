// HTTP раздела: уведомления на сайте — лента, непрочитанные, прочитано, настройки push (service/app/notifications/router.py).
import type { FastifyRequest } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser } from '../auth'
import type { Viewer } from '../auth'
import { Unauthorized } from '../errors'
import { notificationSchema, okSchema, readBody, settingsBody, settingsSchema, unreadSchema } from './schemas'
import * as service from './service'

const TAG = 'уведомления'

function userOf(request: FastifyRequest): Viewer {
  if (request.viewer === null) throw new Unauthorized('войдите')
  return request.viewer
}

export const notificationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app
  const onRequest = requireUser

  app.get('/notifications', {
    onRequest,
    schema: {
      tags: [TAG],
      summary: 'Уведомления',
      description: 'Новые первыми, последние 50: комментарии к вашим рецептам, ответы на ваши комментарии '
        + 'и напоминания о брожении.',
      response: { 200: z.array(notificationSchema) },
    },
  }, request => service.listNotices(deps, userOf(request)))

  app.get('/notifications/unread', {
    onRequest,
    schema: { tags: [TAG], summary: 'Сколько непрочитанных', response: { 200: unreadSchema } },
  }, request => service.unreadCount(deps, userOf(request)))

  app.post('/notifications/read', {
    onRequest,
    schema: { tags: [TAG], summary: 'Отметить прочитанными', body: readBody, response: { 200: okSchema } },
  }, async (request) => {
    await service.markRead(deps, userOf(request), request.body.ids)
    return { ok: true }
  })

  app.get('/notifications/settings', {
    onRequest,
    schema: { tags: [TAG], summary: 'Настройки уведомлений', response: { 200: settingsSchema } },
  }, request => service.getSettings(deps, userOf(request)))

  app.put('/notifications/settings', {
    onRequest,
    schema: {
      tags: [TAG],
      summary: 'Изменить настройки уведомлений',
      description: 'Не указанное — как было.',
      body: settingsBody,
      response: { 200: settingsSchema },
    },
  }, request => service.setSettings(deps, userOf(request), request.body))
}
