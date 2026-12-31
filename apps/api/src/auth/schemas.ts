// Схемы API входа, профиля и администрирования (service/app/auth/schemas.py) → OpenAPI.
import { z } from 'zod'

const roleSchema = z.enum(['user', 'admin'])

/**
 * Строка не длиннее max знаков — по кодовым точкам, как len() у Python (а не по единицам UTF-16, как у z.max):
 * пароль из эмодзи, принятый старым сервисом, не должен отказать на входе. maxLength в OpenAPI — те же знаки.
 */
const text = (max: number) => z.string().superRefine((value, ctx) => {
  if (value.length > max && [...value].length > max) {
    ctx.addIssue({ code: 'too_big', origin: 'string', maximum: max, inclusive: true, message: `String should have at most ${max} characters` })
  }
}).meta({ maxLength: max })

export const credentialsSchema = z.object({
  email: text(254),
  password: text(128),
})

export const registerSchema = credentialsSchema.extend({
  name: text(40).nullish().describe('ник, необязателен: 3–24 знака, буквы (русские или латинские), цифры, _ и -'),
})

export const nameSchema = z.object({ name: text(40).describe('новый ник') })
export const emailSchema = z.object({ email: text(254) })
export const tokenSchema = z.object({ token: text(200).describe('токен из ссылки в письме') })
export const resetSchema = z.object({ token: text(200), password: text(128) })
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
