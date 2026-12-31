// Схемы API входа, профиля и администрирования (service/app/auth/schemas.py) → OpenAPI.
import { z } from 'zod'

const roleSchema = z.enum(['user', 'admin'])

export const credentialsSchema = z.object({
  email: z.string().max(254),
  password: z.string().max(128),
})

export const registerSchema = credentialsSchema.extend({
  name: z.string().max(40).nullish().describe('ник, необязателен: 3–24 знака, буквы (русские или латинские), цифры, _ и -'),
})

export const nameSchema = z.object({ name: z.string().max(40).describe('новый ник') })
export const emailSchema = z.object({ email: z.string().max(254) })
export const tokenSchema = z.object({ token: z.string().max(200).describe('токен из ссылки в письме') })
export const resetSchema = z.object({ token: z.string().max(200), password: z.string().max(128) })
export const roleBodySchema = z.object({ role: roleSchema })

export const meSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable().describe('ник — его видят все; нет — «Неизвестный пивовар»'),
  avatar: z.string().nullable().describe('адрес аватара; нет — интерфейс рисует бокал'),
  emailVerified: z.boolean(),
  role: roleSchema,
})

export const brewerSchema = z.object({
  id: z.string().describe('по нему интерфейс рисует бокал, если аватара нет'),
  name: z.string(),
  avatar: z.string().nullable(),
  joinedAt: z.number().describe('когда зарегистрировался'),
  recipes: z.number().int().describe('опубликованных рецептов'),
})

export const adminUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: roleSchema,
  emailVerified: z.boolean(),
  createdAt: z.number(),
  recipes: z.number().int().describe('рецептов всего, личных и опубликованных'),
})

export const okSchema = z.object({ ok: z.boolean() })
export const uidParams = z.object({ uid: z.string() })
export const nickParams = z.object({ nick: z.string() })

export type Me = z.infer<typeof meSchema>
export type Brewer = z.infer<typeof brewerSchema>
export type AdminUser = z.infer<typeof adminUserSchema>
