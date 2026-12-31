// HTTP раздела: уведомления на сайте — лента, непрочитанные, прочитано, настройки push (service/app/notifications/router.py).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser, viewerOf } from '../auth'
import { okSchema } from '../schemas'
import { notificationSchema, readBody, settingsBody, settingsSchema, unreadSchema } from './schemas'
import * as service from './service'

const TAG = 'уведомления'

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
  }, request => service.listNotices(deps, viewerOf(request)))

  app.get('/notifications/unread', {
    onRequest,
    schema: { tags: [TAG], summary: 'Сколько непрочитанных', response: { 200: unreadSchema } },
  }, request => service.unreadCount(deps, viewerOf(request)))

  app.post('/notifications/read', {
    onRequest,
    schema: { tags: [TAG], summary: 'Отметить прочитанными', body: readBody, response: { 200: okSchema } },
  }, async (request) => {
    await service.markRead(deps, viewerOf(request), request.body.ids)
    return { ok: true }
  })

  app.get('/notifications/settings', {
    onRequest,
    schema: { tags: [TAG], summary: 'Настройки уведомлений', response: { 200: settingsSchema } },
  }, request => service.getSettings(deps, viewerOf(request)))

  app.put('/notifications/settings', {
    onRequest,
    schema: {
      tags: [TAG],
      summary: 'Изменить настройки уведомлений',
      description: 'Не указанное — как было.',
      body: settingsBody,
      response: { 200: settingsSchema },
    },
  }, request => service.setSettings(deps, viewerOf(request), request.body))
}
