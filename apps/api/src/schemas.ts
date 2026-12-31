// Схемы API, общие для разделов.
import { additionSlotSchema } from '@hoplab/core'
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

// ── пивоварня: то, что видят и журнал варок, и раздел пивоварни ─────────────────

/** Виды событий пивоварни в контракте (Literal EventKind у Python): в OpenAPI — это перечисление, как у Python. Сам
 *  словарь протокола агента открыт (events.kind без check, у перенесённых варок есть прежний вид start), поэтому при
 *  отдаче проверяется только строка: Python на такой партии отдал бы 500, здесь страница открывается. */
const EVENT_KINDS = ['alert', 'alertCleared', 'step', 'addition', 'added', 'end', 'powerOff', 'error', 'offline', 'online'] as const

const deviceStepSchema = z.object({
  temp: z.number(),
  minutes: z.int(),
  watts: z.int(),
  additions: z.array(z.int()).describe('таймеры закладок, мин до конца шага'),
  boil: z.boolean(),
  name: z.string().nullish(),
}).meta({ id: 'DeviceStep' })

/** Рецепт, как он загружен в пивоварню (снимок агента и история варки). */
export const deviceRecipeSchema = z.object({
  name: z.string().nullish().describe('известно, если рецепт загружен из приложения'),
  id: z.string().nullish(),
  brewId: z.string().nullish().describe('партия, под которую загружена программа («Сварить»)'),
  steps: z.array(deviceStepSchema),
}).meta({ id: 'DeviceRecipe' })

/** Событие пивоварни (лента событий, страница варки, поток SSE). */
export const brewEventSchema = z.object({
  kind: z.string().meta({ enum: [...EVENT_KINDS] }),
  text: z.string(),
  at: z.number(),
  alert: z.string().nullish(),
  step: z.int().nullish(),
  addition: additionSlotSchema.nullish(),
}).meta({ id: 'BrewEvent' })

/** Точки графика температуры: [unix-время, °C, цель °C]. */
export const readingsSchema = z.array(z.tuple([z.number(), z.number(), z.number().nullable()]))
