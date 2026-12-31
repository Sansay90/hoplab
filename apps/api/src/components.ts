// Именованные схемы OpenAPI. Схема получает имя через `.meta({ id: 'Имя' })` (реестр zod) — имена те же, что у
// Python-сервиса: по ним интерфейс (nuxt-open-fetch) импортирует типы `components['schemas']['Recipe']`.
import type { SwaggerTransformObject } from '@fastify/swagger'
import { jsonSchemaTransformObject } from 'fastify-type-provider-zod'

const INPUT = /^(.+)Input$/
const MAX_SAFE = Number.MAX_SAFE_INTEGER

/**
 * fastify-type-provider-zod делает из каждой именованной схемы две: `Имя` (ответ) и `ИмяInput` (запрос). У Python-сервиса
 * она одна, в форме запроса: поле со значением по умолчанию не обязательно (для типов интерфейса это то же самое —
 * openapi-typescript считает поле со `default` непустым). Парные компоненты склеиваются: остаётся `Имя` в форме
 * запроса, ссылки `ИмяInput` переписываются. Схема, которая встречается только в ответах, остаётся как есть.
 */
export const mergeInputOutput: SwaggerTransformObject = (document) => {
  const doc = jsonSchemaTransformObject(document) as { components?: { schemas?: Record<string, unknown> } }
  const schemas = doc.components?.schemas
  if (!schemas) return doc as ReturnType<SwaggerTransformObject>
  const renamed = new Map<string, string>()
  for (const name of Object.keys(schemas)) {
    const base = INPUT.exec(name)?.[1]
    if (base !== undefined && base in schemas) renamed.set(name, base)
  }
  for (const [input, base] of renamed) {
    schemas[base] = schemas[input]
    delete schemas[input]
  }
  const fix = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fix)
    if (typeof value !== 'object' || value === null) return value
    const node = value as Record<string, unknown>
    // как у Python: `default: null` и значение по умолчанию у поля-модели (`default_factory`) в схему не попадают —
    // иначе openapi-typescript сделал бы такие поля обязательными в типе
    const noDefault = '$ref' in node
    // `z.int()` описывается границами безопасного целого — у Python просто integer
    const safeInt = node.type === 'integer'
    return Object.fromEntries(Object.entries(node).filter(([key, item]) =>
      !(key === 'default' && (item === null || noDefault))
      && !(safeInt && ((key === 'minimum' && item === -MAX_SAFE) || (key === 'maximum' && item === MAX_SAFE)))).map(([key, item]) => {
      // zod не описывает значение по умолчанию у схемы с преобразованием (флаг в адресе: 'true' → true) — его
      // задают ключом x-default
      if (key === 'x-default') return ['default', item]
      if (key === '$ref' && typeof item === 'string') {
        const name = item.slice('#/components/schemas/'.length)
        return [key, `#/components/schemas/${renamed.get(name) ?? name}`]
      }
      return [key, fix(item)]
    }))
  }
  const fixed = fix(doc) as { components: { schemas: Record<string, unknown> } }
  // порядок компонент не зависит от порядка загрузки модулей (в сборке он другой, чем в dev): по алфавиту, как у FastAPI
  fixed.components.schemas = Object.fromEntries(Object.entries(fixed.components.schemas).sort(([a], [b]) => a < b ? -1 : 1))
  return fixed as ReturnType<SwaggerTransformObject>
}
