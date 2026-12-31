// Схемы API, общие для разделов.
import { z } from 'zod'

/** Действие без данных отвечает { ok: true } (в Python — schemas.Ok). */
export const okSchema = z.object({ ok: z.boolean() })

/**
 * Строка не длиннее max знаков — по кодовым точкам, как len() у Python (а не по единицам UTF-16, как у z.max):
 * имя или пароль из эмодзи, принятые старым сервисом, не должны отказать. maxLength в OpenAPI — те же знаки.
 */
export const text = (max: number) => z.string().superRefine((value, ctx) => {
  if (value.length > max && [...value].length > max) {
    ctx.addIssue({ code: 'too_big', origin: 'string', maximum: max, inclusive: true, message: `String should have at most ${max} characters` })
  }
}).meta({ maxLength: max })
