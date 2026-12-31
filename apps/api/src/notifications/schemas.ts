// Схемы API уведомлений на сайте (service/app/notifications/schemas.py) → OpenAPI. Время — unix-секунды.
import { z } from 'zod'

const authorSchema = z.object({
  id: z.string().describe('по нему интерфейс рисует бокал, если аватара нет'),
  name: z.string().nullable().describe('ник; нет — «Неизвестный пивовар», страницы у такого нет'),
  avatar: z.string().nullable(),
})

export const notificationSchema = z.object({
  id: z.string(),
  kind: z.enum(['comment', 'reply', 'brew']).describe('comment — к вашему рецепту, reply — ответ вам, brew — напоминание о брожении'),
  createdAt: z.number(),
  read: z.boolean(),
  actor: authorSchema.nullable().describe('кто написал (комментарий, ответ)'),
  recipe: z.object({ id: z.string(), name: z.string() }).nullable(),
  commentId: z.string().nullable().describe('комментарий на странице рецепта — якорь #c-{commentId}'),
  brew: z.object({ id: z.string(), name: z.string() }).nullable().describe('варка (напоминание)'),
  title: z.string().nullable().describe('напоминание: что пора сделать'),
  text: z.string().describe('начало комментария или подробности напоминания'),
})

export const unreadSchema = z.object({ count: z.int() })
export const readBody = z.object({
  ids: z.array(z.string()).nullish().describe('какие отметить прочитанными; не указаны — все'),
})
export const settingsSchema = z.object({
  pushComments: z.boolean().describe('push на устройства о комментариях и ответах'),
  pushBrews: z.boolean().describe('push на устройства — напоминания о брожении'),
})
export const settingsBody = z.object({ pushComments: z.boolean().nullish(), pushBrews: z.boolean().nullish() })
export const okSchema = z.object({ ok: z.boolean() })

export type Notification = z.infer<typeof notificationSchema>
