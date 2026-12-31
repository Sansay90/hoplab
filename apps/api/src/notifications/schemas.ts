// Схемы API уведомлений на сайте (service/app/notifications/schemas.py) → OpenAPI. Время — unix-секунды.
import { z } from 'zod'
import { authorSchema } from '../schemas'

export const notificationSchema = z.object({
  id: z.string(),
  kind: z.enum(['comment', 'reply', 'brew']).describe('comment — к вашему рецепту, reply — ответ вам, brew — напоминание о брожении'),
  createdAt: z.number(),
  read: z.boolean(),
  actor: authorSchema.nullish().describe('кто написал (комментарий, ответ)'),
  recipe: z.object({ id: z.string(), name: z.string() }).meta({ id: 'NoticeRecipe' }).nullish(),
  commentId: z.string().nullish().describe('комментарий на странице рецепта — якорь #c-{commentId}'),
  brew: z.object({ id: z.string(), name: z.string() }).meta({ id: 'NoticeBrew' }).nullish().describe('варка (напоминание)'),
  title: z.string().nullish().describe('напоминание: что пора сделать'),
  text: z.string().describe('начало комментария или подробности напоминания'),
}).meta({ id: 'NotificationOut' })

export const unreadSchema = z.object({ count: z.int() }).meta({ id: 'Unread' })
export const readBody = z.object({
  ids: z.array(z.string()).nullish().describe('какие отметить прочитанными; не указаны — все'),
}).meta({ id: 'ReadIn' })
export const settingsSchema = z.object({
  pushComments: z.boolean().describe('push на устройства о комментариях и ответах'),
  pushBrews: z.boolean().describe('push на устройства — напоминания о брожении'),
}).meta({ id: 'NoticeSettings' })
export const settingsBody = z.object({ pushComments: z.boolean().nullish(), pushBrews: z.boolean().nullish() }).meta({ id: 'NoticeSettingsEdit' })

export type Notification = z.infer<typeof notificationSchema>
