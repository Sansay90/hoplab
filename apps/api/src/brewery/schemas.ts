// Схемы HTTP API пивоварни (service/app/brewery/schemas.py: Snapshot, Timer, DeviceSettings, Energy, Limits, OnOff,
// ManualMode, FlowLevel, SettingsUpdate) → OpenAPI. Имена и обязательность — как у Python. DeviceRecipe и BrewEvent —
// общие с журналом варок (src/schemas.ts). Сообщения агента проверяет protocol.ts, здесь — только ответы и тела HTTP.
import { additionSlotSchema } from '@hoplab/core'
import { z } from 'zod'
import { deviceRecipeSchema } from '../schemas'

const timerSchema = z.object({
  minutes: z.int().nullish().describe('DP 6: минуты шага с округлением вверх'),
  remaining: z.number().nullish().describe('оценка остатка шага, с'),
  counting: z.boolean().describe('идёт ли отсчёт (температура шага достигнута)'),
  at: z.number().describe('момент оценки, unix-время агента'),
}).meta({ id: 'Timer' })

const settingsSchema = z.object({
  calibration: z.number().nullish(),
  boilCompensation: z.number().nullish(),
  unit: z.string().nullish(),
  model: z.string().nullish(),
  maxWatts: z.int().nullish(),
}).meta({ id: 'DeviceSettings' })

const energySchema = z.object({
  wh: z.number().describe('Вт·ч с начала текущей программы (варки)'),
  watts: z.int().describe('оценка мощности ТЭНа сейчас'),
}).describe('Оценка расхода электричества ТЭНом (±20–30 %) — energy.py.').meta({ id: 'Energy' })

export const snapshotSchema = z.object({
  online: z.boolean(),
  brewId: z.string().nullish().describe('идущая варка пивоварни — её партия'),
  power: z.boolean(),
  running: z.boolean().describe('DP 2 «старт» как есть: пивоварня не снимает его ни в конце программы, ни при выключении — идёт ли программа, смотреть по status'),
  status: z.union([z.enum(['idle', 'paused', 'running']), z.int()]).nullish(),
  mode: z.union([z.enum(['manual', 'recipe']), z.int()]).nullish(),
  temp: z.number().nullish(),
  setpoint: z.number().nullish(),
  manualMinutes: z.int().nullish(),
  manualWatts: z.int().nullish(),
  pump: z.boolean(),
  flow: z.int().nullish(),
  step: z.int(),
  stepTarget: z.number().nullish(),
  timer: timerSchema,
  alert: z.union([z.enum(['malt', 'mashEnd']), z.string()]).nullish(),
  error: z.int(),
  settings: settingsSchema,
  deviceRecipe: deviceRecipeSchema.nullish(),
  additions: z.array(additionSlotSchema),
  additionsPending: z.array(additionSlotSchema)
    .describe('закладки, о которых напомнили, — ждут «Заложил»; после конца программы остаются (и «в конце кипячения» — по её концу), пока не заложили или не загрузили и не запустили новую'),
  energy: energySchema,
}).meta({ id: 'Snapshot' })

export const limitsSchema = z.object({
  maxSteps: z.int(),
  maxAdditions: z.int().describe('разных времён закладок на кипячение'),
  minTemp: z.number(),
  maxTemp: z.number(),
  boilTemp: z.number(),
  minWatts: z.int(),
  maxWatts: z.int().nullish().describe('потолок модели; None — модель неизвестна'),
  wattsStep: z.int().default(100).describe('мощность задаётся кратно этому шагу, W'),
}).describe('Ограничения пивоварни — сообщает агент (agent/PROTOCOL.md); интерфейс проверяет рецепт по ним же.')
  .meta({ id: 'Limits' })

export const onOffSchema = z.object({ on: z.boolean() }).meta({ id: 'OnOff' })
export const manualSchema = z.object({ setpoint: z.number(), minutes: z.int(), watts: z.int() }).meta({ id: 'ManualMode' })
export const flowSchema = z.object({ level: z.int() }).meta({ id: 'FlowLevel' })
export const settingsUpdateSchema = z.object({
  calibration: z.number().nullish(),
  boilCompensation: z.number().nullish(),
}).meta({ id: 'SettingsUpdate' })

export const historyQuery = z.object({
  // десятичное целое, как int в FastAPI
  minutes: z.preprocess(v => (typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v) ? Number(v) : v),
    z.int().min(1).max(7 * 24 * 60).default(360)),
})
/** Привязка кнопки из push (необязательно: интерфейс зовёт без неё): пивоварня, код подсказки, варка закладки. */
export const confirmQuery = z.object({
  device: z.string().max(64).optional().describe('пивоварня, от которой подсказка (кнопка в push)'),
  alert: z.string().max(64).optional().describe('какую подсказку подтверждаем (кнопка в push)'),
})
/** Старт со страницы партии (необязательно: без параметра — как раньше): какую партию пивовар запускает. */
export const startRecipeQuery = z.object({
  brew: z.string().max(64).optional().describe('партия, программу которой запускаем (страница партии)'),
})
export const ackQuery = z.object({
  device: z.string().max(64).optional().describe('пивоварня, от которой закладка (кнопка в push)'),
  brew: z.string().max(64).optional().describe('варка, в которой закладка (кнопка в push)'),
})

export const additionParams = z.object({
  minutes: z.preprocess(v => (typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v) ? Number(v) : v), z.int()),
})
