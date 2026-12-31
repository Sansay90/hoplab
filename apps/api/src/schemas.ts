// Схемы API, общие для разделов.
import { z } from 'zod'

/** Действие без данных отвечает { ok: true } (в Python — schemas.Ok). */
export const okSchema = z.object({ ok: z.boolean().default(true) }).meta({ id: 'Ok' })

/**
 * Строка не длиннее max знаков — по кодовым точкам, как len() у Python (а не по единицам UTF-16, как у z.max):
 * имя или пароль из эмодзи, принятые старым сервисом, не должны отказать. maxLength в OpenAPI — те же знаки.
 */
export const text = (max: number) => z.string().superRefine((value, ctx) => {
  if (value.length > max && [...value].length > max) {
    ctx.addIssue({ code: 'too_big', origin: 'string', maximum: max, inclusive: true, message: `String should have at most ${max} characters` })
  }
}).meta({ maxLength: max })

/** Пивовар, как его видят все: без почты (в Python — auth.schemas.Author). */
export const authorSchema = z.object({
  id: z.string().describe('по нему интерфейс рисует бокал, если аватара нет'),
  name: z.string().nullish().describe('ник; нет — «Неизвестный пивовар», страницы у такого нет'),
  avatar: z.string().nullish(),
}).meta({ id: 'Author', description: 'Пивовар, как его видят все: без почты.' })

/** Голос: 1 — нравится, −1 — не нравится, 0 — снять (рецепт и комментарий). */
export const voteBodySchema = z.object({ value: z.int().describe('1 — нравится, −1 — не нравится, 0 — снять голос') }).meta({ id: 'VoteIn' })
export const votesSchema = z.object({ likes: z.int(), dislikes: z.int(), vote: z.int() }).meta({ id: 'Votes' })
