// Схемы API оборудования (service/app/brewery/schemas.py: EquipmentIn, EquipmentNew, Equipment, EquipmentCategory) → OpenAPI.
import { KIND_IDS } from '@hoplab/core'
import { z } from 'zod'
import { text } from '../schemas'

const propValue = z.union([z.boolean(), z.number(), z.string()])

const VOLUME = 'система: л после кипячения — партия новых рецептов'
const EFFICIENCY = 'система: эффективность для новых рецептов, %; не указана — средняя из каталога'
const EVAPORATION = 'система: испарение при кипячении без крышки, л/ч; не указано — среднее из каталога'
const KETTLE = 'система: объём котла до краёв, л — предупредить, если варка не влезает'
const NOTES = 'модель, где куплено, особенности'

export const equipmentInSchema = z.object({
  name: text(60),
  volume: z.number().nullish().describe(VOLUME),
  efficiency: z.number().nullish().describe(EFFICIENCY),
  evaporation: z.number().nullish().describe(EVAPORATION),
  kettle: z.number().nullish().describe(KETTLE),
  props: z.record(z.string(), propValue.nullable()).default({}).describe('не система: параметры вида по каталогу; пустые не сохраняются'),
  notes: text(2000).nullish().describe(NOTES),
}).describe('Оборудование. У варочной системы — объём и эффективность для новых рецептов, испарение для расчёта воды, котёл; у прочего — параметры вида (props). Пределы, точность и средние — по каталогу (GET /api/equipment/kinds); чужое для вида или вне пределов — 400.').meta({ id: 'EquipmentIn' })

export const equipmentNewSchema = equipmentInSchema.extend({
  kind: z.enum(KIND_IDS).default('manual')
    .describe('вид из каталога: manual — кастрюля или котёл, easybrew — Easy Brew Connect, fermenter — ферментер…'),
}).meta({ id: 'EquipmentNew' })

const programWattsSchema = z.object({
  mash: z.array(z.int()).describe('по паузам затирания, W'),
  boil: z.int().nullish().describe('кипячение, W'),
  heat: z.int().nullish().describe('нагрев до первой паузы, W'),
}).meta({ id: 'ProgramWatts' })

// Форма ответа — как у Equipment в сервисе на Python: в service/app/brewery/schemas.py у параметров, заметок и props
// есть значения по умолчанию, поэтому в OpenAPI они не обязательны (хотя в ответе ключи есть всегда).
export const equipmentSchema = z.object({
  id: z.string(),
  name: text(60),
  kind: z.string().describe('вид из каталога; вида там уже нет — видно как «Другое» (category other)'),
  category: z.string().describe('группа каталога: brew, mill, chill, ferment, measure, yeast, package, other'),
  system: z.boolean().describe('варочная система: на ней варят, у неё объём, эффективность и испарение'),
  connected: z.boolean().describe('пивоварня привязана к сайту (агент её завёл)'),
  controlled: z.boolean().describe('пивоварня, которой сейчас управляет сайт: её связь, калибровка, команды'),
  main: z.boolean().describe('основная варочная система — для новых рецептов и расчётов'),
  volume: z.number().nullish().describe(VOLUME),
  efficiency: z.number().nullish().describe(EFFICIENCY),
  evaporation: z.number().nullish().describe(EVAPORATION),
  kettle: z.number().nullish().describe(KETTLE),
  props: z.record(z.string(), propValue).optional().meta({ default: {} }),
  notes: text(2000).nullish().describe(NOTES),
  watts: programWattsSchema.nullish().describe('мощность ТЭНа последней партии на нём — подставить в «Сварить» (только в списке оборудования)'),
}).meta({ id: 'Equipment' })

const optionSchema = z.object({ value: z.string(), label: z.string() }).meta({ id: 'EquipmentOption' })

const fieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['number', 'select', 'bool']),
  unit: z.string().nullish(),
  min: z.number().nullish(),
  max: z.number().nullish(),
  step: z.number().nullish(),
  digits: z.int().nullish(),
  prefix: z.string().nullish(),
  default: z.number().nullish(),
  short: z.string().nullish(),
  options: z.array(optionSchema).nullish(),
  help: z.string().nullish(),
}).meta({ id: 'EquipmentField' })

export const categorySchema = z.object({
  id: z.string(),
  label: z.string(),
  kinds: z.array(z.object({
    id: z.enum(KIND_IDS),
    label: z.string(),
    hint: z.string(),
    system: z.boolean(),
    fields: z.array(fieldSchema),
  }).meta({ id: 'EquipmentKindInfo' })),
}).meta({ id: 'EquipmentCategory' })

export const equipmentParams = z.object({ eid: z.string() })

export type EquipmentView = z.infer<typeof equipmentSchema>
export type EquipmentIn = z.infer<typeof equipmentInSchema>
export type EquipmentNew = z.infer<typeof equipmentNewSchema>
