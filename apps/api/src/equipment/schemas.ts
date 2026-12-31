// Схемы API оборудования (service/app/brewery/schemas.py: EquipmentIn, EquipmentNew, Equipment, EquipmentCategory) → OpenAPI.
import { KIND_IDS } from '@hoplab/core'
import { z } from 'zod'

const propValue = z.union([z.boolean(), z.number(), z.string()])

export const equipmentInSchema = z.object({
  name: z.string().max(60),
  volume: z.number().nullish().describe('система: л после кипячения — партия новых рецептов'),
  efficiency: z.number().nullish().describe('система: эффективность для новых рецептов, %; не указана — средняя из каталога'),
  evaporation: z.number().nullish().describe('система: испарение при кипячении без крышки, л/ч; не указано — среднее из каталога'),
  kettle: z.number().nullish().describe('система: объём котла до краёв, л — предупредить, если варка не влезает'),
  props: z.record(z.string(), propValue.nullable()).default({}).describe('не система: параметры вида по каталогу; пустые не сохраняются'),
  notes: z.string().max(2000).nullish().describe('модель, где куплено, особенности'),
}).describe('Оборудование. У варочной системы — объём и эффективность для новых рецептов, испарение для расчёта воды, котёл; у прочего — параметры вида (props). Пределы, точность и средние — по каталогу (GET /api/equipment/kinds); чужое для вида или вне пределов — 400.')

export const equipmentNewSchema = equipmentInSchema.extend({
  kind: z.enum(KIND_IDS).default('manual')
    .describe('вид из каталога: manual — кастрюля или котёл, easybrew — Easy Brew Connect, fermenter — ферментер…'),
})

const programWattsSchema = z.object({
  mash: z.array(z.int()).describe('по паузам затирания, W'),
  boil: z.int().nullish().describe('кипячение, W'),
  heat: z.int().nullish().describe('нагрев до первой паузы, W'),
})

export const equipmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string().describe('вид из каталога; вида там уже нет — видно как «Другое» (category other)'),
  category: z.string().describe('группа каталога: brew, mill, chill, ferment, measure, yeast, package, other'),
  system: z.boolean().describe('варочная система: на ней варят, у неё объём, эффективность и испарение'),
  connected: z.boolean().describe('пивоварня привязана к сайту (агент её завёл)'),
  controlled: z.boolean().describe('пивоварня, которой сейчас управляет сайт: её связь, калибровка, команды'),
  main: z.boolean().describe('основная варочная система — для новых рецептов и расчётов'),
  volume: z.number().nullable(),
  efficiency: z.number().nullable(),
  evaporation: z.number().nullable(),
  kettle: z.number().nullable(),
  props: z.record(z.string(), propValue),
  notes: z.string().nullable(),
  watts: programWattsSchema.nullish().describe('мощность ТЭНа последней партии на нём — подставить в «Сварить» (только в списке оборудования)'),
})

const optionSchema = z.object({ value: z.string(), label: z.string() })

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
})

export const categorySchema = z.object({
  id: z.string(),
  label: z.string(),
  kinds: z.array(z.object({
    id: z.string(),
    label: z.string(),
    hint: z.string(),
    system: z.boolean(),
    fields: z.array(fieldSchema),
  })),
})

export const equipmentParams = z.object({ eid: z.string() })

export type EquipmentView = z.infer<typeof equipmentSchema>
export type EquipmentIn = z.infer<typeof equipmentInSchema>
export type EquipmentNew = z.infer<typeof equipmentNewSchema>
