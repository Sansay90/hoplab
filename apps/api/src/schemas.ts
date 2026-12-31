// Схемы API, общие для разделов.
import { z } from 'zod'

/** Действие без данных отвечает { ok: true } (в Python — schemas.Ok). */
export const okSchema = z.object({ ok: z.boolean() })
