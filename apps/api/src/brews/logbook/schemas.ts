// Схемы API журнала варок (service/app/brewery/schemas.py: BrewSummary, BrewDetail, BrewIn, BrewEntry*, BrewPlan,
// BrewDayStep, BrewEvent, DeviceRecipe) → OpenAPI. Плотность — SG, время — unix-секунды. Рецепт партии — recipeSchema
// из core.
import { additionSlotSchema, BREW_PHASES, BREW_STATUSES, ENTRY_KINDS, recipeSchema } from '@hoplab/core'
import { z } from 'zod'

const entryKind = z.enum(ENTRY_KINDS)

const equipmentRefSchema = z.object({ id: z.string(), name: z.string() }).describe('Оборудование, на котором варили.')

export const brewSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(BREW_STATUSES).describe('исход программы пивоварни: running — идёт; у партии без пивоварни — идёт ли варочный день'),
  phase: z.enum(BREW_PHASES).describe('где партия: варочный день (до задачи дрожжей или «закончить»), брожение, разлито, вылито'),
  manual: z.boolean().describe('записана вручную, без пивоварни'),
  recipeId: z.string().nullable().describe('рецепт библиотеки; null — рецепт из Smart Life или удалён'),
  equipment: equipmentRefSchema.nullable().describe('на чём варили'),
  startedAt: z.number().describe('unix-время'),
  endedAt: z.number().nullable(),
  energyWh: z.number().describe('оценка расхода электричества ТЭНом, Вт·ч (±20–30 %)'),
  og: z.number().nullable().describe('начальная плотность по факту (последний замер OG), SG'),
  fg: z.number().nullable().describe('конечная плотность по факту (последний замер FG), SG'),
  abv: z.number().nullable().describe('крепость по факту, % об.'),
  volume: z.number().nullable().describe('объём в ферментере по факту, л'),
  fermentStart: z.number().nullable()
    .describe('начало брожения: задача дрожжей, иначе конец варочного дня, если в плане есть брожение; unix-время'),
  packagedAt: z.number().nullable().describe('розлив — брожение позади; unix-время'),
  dumpedAt: z.number().nullable().describe('партия вылита; unix-время'),
  entries: z.int().describe('записей в журнале'),
})

const fermentStageSchema = z.object({
  name: z.string().nullable().default(null),
  temp: z.number(),
  days: z.number().describe('until = days — сколько держать; gravity и fg — примерно сколько дней'),
  until: z.enum(['gravity', 'fg', 'days']).default('days')
    .describe('когда к следующему: плотность дошла до цели, плотность перестала падать, прошли дни'),
  gravity: z.number().nullable().default(null).describe('until = gravity: цель по рецепту, SG; в партии — от фактической OG'),
})

const dryHopDaySchema = z.object({
  day: z.int().nullable().default(null).describe('день брожения; при gravity — примерный; null — не указан'),
  gravity: z.number().nullable().default(null).describe('при какой плотности, SG; в партии — от фактической OG'),
  items: z.array(z.string()).describe('«Citra 100 г»'),
})

export const brewPlanSchema = z.object({
  og: z.number().nullish(),
  fg: z.number().nullish(),
  abv: z.number().nullish(),
  volume: z.number().nullish().describe('л после кипячения'),
  efficiency: z.number().nullish(),
  fermentation: z.array(fermentStageSchema).nullish().describe('этапы брожения'),
  dryHops: z.array(dryHopDaySchema).nullish().describe('сухое охмеление по дням брожения'),
}).describe('Что задумано по рецепту на момент варки.')

const deviceStepSchema = z.object({
  temp: z.number(),
  minutes: z.int(),
  watts: z.int(),
  additions: z.array(z.int()).describe('таймеры закладок, мин до конца шага'),
  boil: z.boolean(),
  name: z.string().nullish(),
})

export const deviceRecipeSchema = z.object({
  name: z.string().nullish().describe('известно, если рецепт загружен из приложения'),
  id: z.string().nullish(),
  brewId: z.string().nullish().describe('партия, под которую загружена программа («Сварить»)'),
  steps: z.array(deviceStepSchema),
})

const brewDayStepSchema = z.object({
  index: z.int(),
  key: z.string(),
  kind: z.enum(['prepare', 'heat', 'mash_in', 'rest', 'sparge', 'boil', 'chill', 'pitch']),
  name: z.string(),
  temp: z.number().nullable(),
  minutes: z.int().nullable().describe('пауза или кипячение — сколько держать; таймер'),
  watts: z.int().nullable().describe('мощность ТЭНа на шаге, W — у партии на пивоварне (нагрев — как у первой паузы)'),
  measures: z.array(entryKind).describe('замеры, которые делают на этом шаге'),
  additions: z.array(z.object({
    minutes: z.int().describe('минут до конца кипячения'),
    label: z.string().describe('«Magnum 26 г, Чиллер»'),
  })).describe('закладки на кипячении, от ранних к поздним'),
  at: z.number().nullable().describe('когда начат по факту (последний переход к нему), unix-время'),
}).describe('Шаг варочного дня из рецепта партии.')

const brewEventSchema = z.object({
  // словарь протокола агента открыт (events.kind без check): alert, alertCleared, step, addition, added, end, powerOff,
  // error, offline, online; у перенесённых варок встречаются и прежние виды (start)
  kind: z.string().describe('вид события пивоварни: alert, alertCleared, step, addition, added, end, powerOff, error, offline, online…'),
  text: z.string(),
  at: z.number(),
  alert: z.string().nullish(),
  step: z.int().nullish(),
  addition: additionSlotSchema.nullish(),
})

export const entryOutSchema = z.object({
  id: z.string(),
  at: z.number().describe('когда это было, unix-время'),
  kind: entryKind,
  value: z.number().nullable().describe('замер: плотность — SG, pH, объём — л, температура — °C; переход к шагу варочного '
    + 'дня — его номер с нуля; переход к этапу — его номер в плане с нуля: первый начинается с задачей дрожжей, поэтому 1 и дальше'),
  text: z.string().nullable(),
})

export const brewDetailSchema = brewSummarySchema.extend({
  entries: z.array(entryOutSchema),
  recipe: deviceRecipeSchema.nullable().describe('рецепт, как он был в пивоварне на момент варки'),
  snapshot: recipeSchema.nullable()
    .describe('рецепт партии: пересчитан под оборудование на момент варки; правка оригинала его не меняет. У варок до снимков — null'),
  plan: brewPlanSchema.nullable().describe('что задумано: показатели и брожение рецепта партии'),
  brewDay: z.array(brewDayStepSchema).describe('шаги варочного дня из рецепта партии'),
  currentStep: z.int().describe('текущий шаг: последний по времени переход — запись step или шаг программы пивоварни по её '
    + 'событиям; дрожжи заданы — последний'),
  events: z.array(brewEventSchema),
})

export const brewInSchema = z.object({
  recipeId: z.string(),
  startedAt: z.number().nullish().describe('день варки, unix-время; не указан — сейчас'),
  equipmentId: z.string().nullish()
    .describe('на чём варят; не указано — основное оборудование. Рецепт партии пересчитывается под его объём и эффективность'),
  watts: z.array(z.int().min(1).max(100_000)).max(40).nullish()
    .describe('мощность ТЭНа на шагах программы, W: по одной на каждую паузу затирания, затем на кипячение — для пивоварни; '
      + 'не указана — при загрузке потолок модели'),
  heatWatts: z.int().min(1).max(100_000).nullish()
    .describe('мощность ТЭНа на нагреве до первой паузы, W; не как у первой паузы — перед ней шаг программы «Нагрев»'),
})

export const entryInSchema = z.object({
  kind: entryKind,
  value: z.number().nullish(),
  text: z.string().nullish(),
  at: z.number().nullish().describe('не указано — сейчас'),
})

export const entryEditSchema = z.object({
  value: z.number().nullish(),
  text: z.string().nullish(),
  at: z.number().nullish().describe('не указано — прежнее'),
})

export const listQuery = z.object({
  recipe: z.string().optional().describe('только варки по этому рецепту'),
  phase: z.enum(BREW_PHASES).optional().describe('только в этой фазе (brewday — варочный день идёт)'),
  // десятичное целое, как int в FastAPI: «0x10», «1e2», «16.0» — 422 (z.coerce.number принял бы их)
  limit: z.preprocess(v => (typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v) ? Number(v) : v), z.int().min(1).max(200).default(200)),
})

/** Точки графика температуры: [unix-время, °C, цель °C]. */
export const readingsSchema = z.array(z.tuple([z.number(), z.number(), z.number().nullable()]))

export const brewParams = z.object({ bid: z.string() })
export const entryParams = z.object({ bid: z.string(), eid: z.string() })

export type BrewSummary = z.infer<typeof brewSummarySchema>
export type BrewDetail = z.infer<typeof brewDetailSchema>
export type BrewPlanView = z.infer<typeof brewPlanSchema>
export type BrewIn = z.infer<typeof brewInSchema>
export type EntryIn = z.infer<typeof entryInSchema>
export type EntryEdit = z.infer<typeof entryEditSchema>
export type EntryOut = z.infer<typeof entryOutSchema>
export type ListQuery = z.infer<typeof listQuery>
