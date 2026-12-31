// Схемы API входа, профиля и администрирования (service/app/auth/schemas.py) → OpenAPI.
import { z } from 'zod'
import { text } from '../schemas'

const roleSchema = z.enum(['user', 'admin'])

export const credentialsSchema = z.object({
  email: text(254),
  password: text(128),
}).meta({ id: 'Credentials' })

export const registerSchema = credentialsSchema.extend({
  name: text(40).nullish().describe('ник, необязателен: 3–24 знака, буквы (русские или латинские), цифры, _ и -'),
}).meta({ id: 'RegisterIn' })

export const nameSchema = z.object({ name: text(40).describe('новый ник') }).meta({ id: 'NameIn' })
export const emailSchema = z.object({ email: text(254) }).meta({ id: 'EmailIn' })
export const tokenSchema = z.object({ token: text(200).describe('токен из ссылки в письме') }).meta({ id: 'TokenIn' })
export const resetSchema = z.object({ token: text(200), password: text(128) }).meta({ id: 'ResetIn' })
export const roleBodySchema = z.object({ role: roleSchema }).meta({ id: 'RoleIn' })

export const meSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullish().describe('ник — его видят все; нет — «Неизвестный пивовар»'),
  avatar: z.string().nullish().describe('адрес аватара; нет — интерфейс рисует бокал'),
  emailVerified: z.boolean(),
  role: roleSchema,
}).meta({ id: 'Me' })

/** Ответ подтверждения почты: passwordReset — подтверждение включило права администратора, а пришло не с сессии
 *  этой учётки: прежние пароль и входы отозваны, пароль задают заново через «Забыли пароль». */
export const verifiedSchema = meSchema.extend({
  passwordReset: z.boolean().describe('пароль и входы отозваны — задать пароль заново через «Забыли пароль»'),
}).meta({ id: 'Verified' })

export const brewerSchema = z.object({
  id: z.string().describe('по нему интерфейс рисует бокал, если аватара нет'),
  name: z.string(),
  avatar: z.string().nullish(),
  joinedAt: z.number().describe('когда зарегистрировался'),
  recipes: z.int().describe('опубликованных рецептов'),
}).meta({ id: 'Brewer' })

export const adminUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullish(),
  role: roleSchema,
  emailVerified: z.boolean(),
  createdAt: z.number(),
  recipes: z.int().describe('рецептов всего, личных и опубликованных'),
}).meta({ id: 'AdminUser' })

export const uidParams = z.object({ uid: z.string() })
export const nickParams = z.object({ nick: z.string() })

export type Me = z.infer<typeof meSchema>
export type Brewer = z.infer<typeof brewerSchema>
export type AdminUser = z.infer<typeof adminUserSchema>
