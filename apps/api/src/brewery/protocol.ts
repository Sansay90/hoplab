// Протокол агента пивоварни: сообщения по WebSocket /api/agent в обе стороны. Описание для человека —
// agent/README.md («Протокол»), отправитель на той стороне — agent/agent/link.py и controller.py. Схемы
// повторяют service/app/brewery/schemas.py (Snapshot, BrewEvent, Limits) и разбор в hub.py.
//
// Записи агента (всё, кроме hello, state и result) несут seq — номер в пределах запуска агента (session).
// Сервис подтверждает запись (ack) только после commit в базу; ack(seq) значит «в базе всё с номером ≤ seq»:
// агент по нему выбрасывает из буфера всё ≤ seq (link.py, _ack).
import { additionSlotSchema } from '@hoplab/core'
import type { Limits } from '@hoplab/core'
import { z } from 'zod'

const nullish = <T extends z.ZodType>(schema: T) => schema.nullish()

// ── части сообщений ───────────────────────────────────────────────────────────

/** Ограничения пивоварни (agent/recipe.py, Controller.limits): ими проверяется программа перед загрузкой. */
export const limitsSchema = z.object({
  maxSteps: z.int(),
  maxAdditions: z.int(),
  minTemp: z.number(),
  maxTemp: z.number(),
  boilTemp: z.number(),
  minWatts: z.int(),
  maxWatts: z.int().nullable().default(null),
  wattsStep: z.int().default(100),
}) satisfies z.ZodType<Limits>

export type DeviceLimits = z.infer<typeof limitsSchema>

const timerSchema = z.object({
  minutes: z.int().nullable().default(null),   // DP 6: минуты шага с округлением вверх
  remaining: z.number().nullable().default(null), // оценка остатка шага, с
  counting: z.boolean(),                       // идёт ли отсчёт (температура шага достигнута)
  at: z.number(),                              // момент оценки, unix-время агента
})

const settingsSchema = z.object({
  calibration: z.number().nullable().default(null),
  boilCompensation: z.number().nullable().default(null),
  unit: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  maxWatts: z.int().nullable().default(null),
})

const deviceStepSchema = z.object({
  temp: z.number(),
  minutes: z.int(),
  watts: z.int(),
  additions: z.array(z.int()),                 // таймеры закладок, мин до конца шага
  boil: z.boolean(),
  name: z.string().nullable().default(null),
})

const deviceRecipeSchema = z.object({
  name: z.string().nullable().default(null),   // известно, если рецепт загружен из приложения
  id: z.string().nullable().default(null),
  brewId: z.string().nullable().default(null), // партия, под которую загружена программа («Сварить»)
  steps: z.array(deviceStepSchema),
})

/** Состояние пивоварни для интерфейса (Controller.snapshot у агента, Snapshot у Python-сервиса). */
export const snapshotSchema = z.object({
  online: z.boolean(),
  brewId: z.string().nullable().default(null), // идущая варка пивоварни — её партия
  power: z.boolean(),
  running: z.boolean(),
  status: z.union([z.enum(['idle', 'paused', 'running']), z.int()]).nullable().default(null),
  mode: z.union([z.enum(['manual', 'recipe']), z.int()]).nullable().default(null),
  temp: z.number().nullable().default(null),
  setpoint: z.number().nullable().default(null),
  manualMinutes: z.int().nullable().default(null),
  manualWatts: z.int().nullable().default(null),
  pump: z.boolean(),
  flow: z.int().nullable().default(null),
  step: z.int(),
  stepTarget: z.number().nullable().default(null),
  timer: timerSchema,
  alert: z.string().nullable().default(null),  // malt, mashEnd или код подсказки
  error: z.int(),
  settings: settingsSchema,
  deviceRecipe: deviceRecipeSchema.nullable().default(null),
  additions: z.array(additionSlotSchema),
  additionsPending: z.array(additionSlotSchema), // закладки, о которых напомнили, — ждут «Заложил»
  energy: z.object({ wh: z.number(), watts: z.int() }), // оценка расхода ТЭНом (±20–30 %)
})

export type Snapshot = z.infer<typeof snapshotSchema>

// Границы чисел записей — то, что примут колонки базы: за ними запись не по схеме (подтверждается и не пишется), а не
// ошибка базы посреди пачки показаний.
/** Время агента — unix-секунды в пределах timestamptz и Date (до 5138 года). */
const unixTime = z.number().min(0).max(1e11)
/** Температура (real в базе): за ±10 000 °C — сбой датчика, а не данные. */
const degrees = z.number().min(-1e4).max(1e4)
/** integer в базе. */
const int32 = z.int().min(-(2 ** 31)).max(2 ** 31 - 1)
/** Предел события целиком (events.data): у Python предела не было, но запись больше этого — уже не событие. */
const EVENT_MAX = 64 * 1024

/** Событие пивоварни (BrewEvent): kind, text, at — колонки events, остальное — events.data. Виды (EventKind
 *  в schemas.py): alert, alertCleared, step, addition, added, end, powerOff, error, offline, online. Словарь
 *  расширяемый — как events.kind в базе без check: новый вид от более нового агента записывается, а не теряется.
 *  Известные поля проверяются, остальные сохраняются как есть (как events.data у Python: всё, кроме kind, text, at). */
const brewEventSchema = z.looseObject({
  kind: z.string().min(1),
  text: z.string(),
  at: unixTime,
  alert: nullish(z.string()),
  step: nullish(int32),
  addition: nullish(additionSlotSchema),
}).refine(e => JSON.stringify(e).length <= EVENT_MAX, `событие больше ${EVENT_MAX / 1024} КБ`)

export type BrewEvent = z.infer<typeof brewEventSchema>

// ── агент → сервис ────────────────────────────────────────────────────────────

const seq = z.int().positive()
const brewId = nullish(z.string())

/** Первое сообщение после подключения: кто агент и какую пивоварню обслуживает. */
export const helloSchema = z.object({
  type: z.literal('hello'),
  agent: nullish(z.string()),                  // версия агента
  session: nullish(z.string()),                // id запуска агента: номера записей — в его пределах
  device: z.object({ tuyaId: z.string().min(1), name: nullish(z.string()) }),
  model: nullish(z.string()),
  limits: nullish(limitsSchema),
  brewId,                                      // незакрытая варка
  brews: nullish(z.array(z.string())),         // варки, о которых у агента остались недосланные записи
})

export const eventSchema = z.object({ type: z.literal('event'), seq, brewId, data: brewEventSchema })

export const readingSchema = z.object({
  type: z.literal('reading'),
  seq,
  brewId,
  at: unixTime,
  temp: degrees,
  target: nullish(degrees),
  step: nullish(int32),
  status: nullish(z.string()),
})

export const brewStartedSchema = z.object({
  type: z.literal('brewStarted'),
  seq,
  id: z.string().min(1),
  at: unixTime,
  name: nullish(z.string()),
  recipeId: nullish(z.string()),
  recipe: nullish(z.record(z.string(), z.unknown())), // программа пивоварни — для истории
})

export const brewUpdatedSchema = z.object({
  type: z.literal('brewUpdated'),
  seq,
  id: z.string().min(1),
  energyWh: z.number(),
})

export const brewFinishedSchema = z.object({
  type: z.literal('brewFinished'),
  seq,
  id: z.string().min(1),
  at: nullish(unixTime),
  status: nullish(z.string()),                 // finished / stopped; другое — как stopped (hub.py)
  energyWh: nullish(z.number()),
})

export const deviceSchema = z.object({
  type: z.literal('device'),
  seq,
  model: nullish(z.string()),
  limits: nullish(limitsSchema),
})

/** Ответ на команду: status — как у HTTP (400 неверные данные, 404 нет такого, 502 не подтвердила, 504 не ответила). */
export const resultSchema = z.object({
  type: z.literal('result'),
  id: z.unknown(),
  ok: z.boolean(),
  status: nullish(z.int()),
  error: nullish(z.string()),
})

/** Конверт любого сообщения: тип и номер записи — до разбора по схеме вида (повтор отбрасывается и у неизвестного). */
export const envelopeSchema = z.looseObject({ type: z.string(), seq: seq.optional() })

export type Hello = z.infer<typeof helloSchema>
export type EventMessage = z.infer<typeof eventSchema>
export type ReadingMessage = z.infer<typeof readingSchema>
export type BrewStarted = z.infer<typeof brewStartedSchema>
export type BrewUpdated = z.infer<typeof brewUpdatedSchema>
export type BrewFinished = z.infer<typeof brewFinishedSchema>
export type CommandResult = z.infer<typeof resultSchema>

// ── сервис → агент ────────────────────────────────────────────────────────────

const welcomeSchema = z.object({ type: z.literal('welcome'), deviceId: z.string() })
const ackSchema = z.object({ type: z.literal('ack'), seq })

/** Команды пивоварне (link.py, COMMANDS) и их аргументы. */
const commandArgsSchemas = {
  power: z.object({ on: z.boolean() }),
  manual: z.object({ setpoint: z.number(), minutes: z.int(), watts: z.int() }),
  run: z.object({ run: z.boolean() }),
  // brewId — партия, которую запускают (страница партии): агент сверяет её с загруженной программой, иначе 409
  startRecipe: z.object({ brewId: z.string().optional() }),
  pump: z.object({ on: z.boolean() }),
  flow: z.object({ level: z.int() }),
  settings: z.object({ calibration: nullish(z.number()), boilCompensation: nullish(z.number()) }),
  confirmAlert: z.object({}),
  ackAddition: z.object({ minutes: z.int() }),
  upload: z.object({ program: z.record(z.string(), z.unknown()) }), // программа в общем виде (agent/README.md)
}

export type CommandName = keyof typeof commandArgsSchemas
export type CommandArgs<N extends CommandName> = z.input<(typeof commandArgsSchemas)[N]>

const commandSchema = z.object({
  type: z.literal('command'),
  id: z.int().positive(),
  name: z.enum(Object.keys(commandArgsSchemas) as [CommandName, ...CommandName[]]),
  args: z.record(z.string(), z.unknown()),
})

/** Любое сообщение сервиса агенту. */
export const serviceMessageSchema = z.discriminatedUnion('type', [welcomeSchema, ackSchema, commandSchema])
export type ServiceMessage = z.infer<typeof serviceMessageSchema>
