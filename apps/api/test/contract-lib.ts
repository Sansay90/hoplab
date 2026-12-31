// Сравнение OpenAPI нового API с контрактом Python-сервиса (apps/web/openapi.json): общий код для test/contract.test.ts.
import { readFileSync } from 'node:fs'

export type Json = Record<string, unknown>
export const PYTHON_SPEC = JSON.parse(readFileSync(new URL('../../web/openapi.json', import.meta.url), 'utf8')) as Json

/** Копия документа с раскрытыми $ref — чтобы проверять форму схемы в тестах, не ходя по компонентам руками. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- документ без схемы типов: тесты ходят по нему как по JSON
export function deref(spec: Json): any {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk)
    if (typeof node !== 'object' || node === null) return node
    const object = node as Json
    if (typeof object.$ref === 'string') return walk(resolve(spec, object.$ref))
    return Object.fromEntries(Object.entries(object).map(([k, v]) => [k, walk(v)]))
  }
  return walk(spec)
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

function resolve(spec: Json, ref: string) {
  return ref.slice(2).split('/').reduce((o, k) => (o as Json)[k] as Json, spec) as Json
}
const refName = (ref: string) => ref.slice('#/components/schemas/'.length)

/**
 * Схема в сравнимом виде: $ref раскрыт, `nullable` и anyOf с null — одно и то же «может быть null», anyOf из простых
 * типов — набор типов. Сравниваются форма (types, enum, items, additionalProperties, properties, required) и default;
 * описания и заголовки — нет; пределы (minimum, maximum, minLength, maxLength) — да.
 * `required` — «поле всегда есть в типе»: перечисленное в required или со значением по умолчанию (openapi-typescript,
 * как его зовёт nuxt-open-fetch, делает такое поле непустым), поэтому «required у ответа» и «default у запроса» — одно.
 */
export function shape(schema: unknown, spec: Json): Json {
  let node = (schema ?? {}) as Json
  while (typeof node.$ref === 'string') node = resolve(spec, node.$ref)
  const types = new Set<string>()
  if (node.nullable === true) types.add('null')
  for (const t of [node.type].flat()) if (typeof t === 'string') types.add(t)
  const complex: Json[] = []
  for (const variant of (node.anyOf ?? node.oneOf ?? []) as unknown[]) {
    const v = shape(variant, spec)
    if (Object.keys(v).every(k => k === 'types')) (v.types as string[]).forEach(t => types.add(t))
    else complex.push(v)
  }
  // «null или X» (anyOf у Python) и «X, nullable» (у Node) — одно и то же
  const single = complex.length === 1 ? complex.pop()! : {}
  for (const t of (single.types ?? []) as string[]) types.add(t)
  const out: Json = { ...single }
  if (types.size) out.types = [...types].sort()
  if (complex.length) out.variants = complex
  if (node.enum) out.enum = node.enum
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength']) if (key in node) out[key] = node[key]
  if (node.items) out.items = shape(node.items, spec)
  if (node.additionalProperties && typeof node.additionalProperties === 'object') out.additional = shape(node.additionalProperties, spec)
  if (node.properties) {
    const properties = node.properties as Json
    out.properties = Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, shape(v, spec)]))
    const withDefault = Object.entries(properties).filter(([, v]) => 'default' in (v as Json)).map(([k]) => k)
    out.required = [...new Set([...((node.required as string[] | undefined) ?? []), ...withDefault])].sort()
  }
  return out
}

/** Расхождения двух сравнимых схем — по одной строке на путь. */
export function diff(a: Json | undefined, b: Json | undefined, path: string, out: string[]) {
  if (JSON.stringify(a) === JSON.stringify(b)) return
  if (a?.properties && b?.properties) {
    const [pa, pb] = [a.properties as Json, b.properties as Json]
    for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) diff(pa[key] as Json | undefined, pb[key] as Json | undefined, `${path}.${key}`, out)
    if (JSON.stringify(a.required) !== JSON.stringify(b.required)) out.push(`${path}: required ${JSON.stringify(a.required)} ≠ ${JSON.stringify(b.required)}`)
    const rest = (o: Json) => JSON.stringify({ ...o, properties: undefined, required: undefined })
    if (rest(a) !== rest(b)) out.push(`${path}: ${rest(a)} ≠ ${rest(b)}`)
    return
  }
  if (a?.items && b?.items) {
    diff(a.items as Json, b.items as Json, `${path}[]`, out)
    const rest = (o: Json) => JSON.stringify({ ...o, items: undefined })
    if (rest(a) !== rest(b)) out.push(`${path}: ${rest(a)} ≠ ${rest(b)}`)
    return
  }
  out.push(`${path}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`)
}

/** Имена компонент, на которые ссылается узел, в том числе через другие компоненты (транзитивно). */
export function refsOf(node: unknown, spec: Json, seen = new Set<string>()): Set<string> {
  if (Array.isArray(node)) node.forEach(item => refsOf(item, spec, seen))
  else if (typeof node === 'object' && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        const name = refName(value)
        if (!seen.has(name)) {
          seen.add(name)
          refsOf(resolve(spec, value), spec, seen)
        }
      } else refsOf(value, spec, seen)
    }
  }
  return seen
}

export const operationsOf = (spec: Json) =>
  Object.entries(spec.paths as Json).flatMap(([path, item]) =>
    METHODS.filter(method => method in (item as Json)).map(method => `${method} ${path}`))

export const operationOf = (spec: Json, key: string) => {
  const [method, path] = key.split(' ') as [string, string]
  return ((spec.paths as Json)[path] as Json)[method] as Json
}

const MEDIA_JSON = 'application/json'
const jsonSchemaOf = (content: unknown) => ((content as Json | undefined)?.[MEDIA_JSON] as Json | undefined)?.schema

/** Расхождения одной операции: параметры, тело, ответы (200, 201 и 422), типы содержимого и имена схем. */
export function compareOperation(ours: Json, theirs: Json, specs: { ours: Json; theirs: Json }, label: string): string[] {
  const out: string[] = []
  const params = (op: Json, spec: Json) => Object.fromEntries(((op.parameters ?? []) as Json[]).map(p => [
    `${p.in as string}:${p.name as string}`, { required: p.required === true, default: (p.schema as Json).default, schema: shape(p.schema, spec) },
  ]))
  const [pa, pb] = [params(ours, specs.ours), params(theirs, specs.theirs)]
  for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const [a, b] = [pa[key] as Json | undefined, pb[key] as Json | undefined]
    if (!a || !b) out.push(`${label} параметр ${key}: ${a ? 'лишний' : 'нет'}`)
    else {
      if (a.required !== b.required) out.push(`${label} параметр ${key}: required ${String(a.required)} ≠ ${String(b.required)}`)
      if (JSON.stringify(a.default) !== JSON.stringify(b.default)) out.push(`${label} параметр ${key}: default ${JSON.stringify(a.default)} ≠ ${JSON.stringify(b.default)}`)
      diff(a.schema as Json, b.schema as Json, `${label} параметр ${key}`, out)
    }
  }
  const bodies = [ours, theirs].map(op => op.requestBody as Json | undefined)
  if (Boolean(bodies[0]) !== Boolean(bodies[1])) out.push(`${label} тело запроса: ${bodies[0] ? 'лишнее' : 'нет'}`)
  else if (bodies[0] && bodies[1]) {
    if (bodies[0].required !== bodies[1].required) out.push(`${label} тело запроса: required ${String(bodies[0].required)} ≠ ${String(bodies[1].required)}`)
    const media = bodies.map(b => Object.keys(b?.content as Json).sort().join(', '))
    if (media[0] !== media[1]) out.push(`${label} тело запроса: типы ${media[0]} ≠ ${media[1]}`)
    const [sa, sb] = [jsonSchemaOf(bodies[0].content), jsonSchemaOf(bodies[1].content)]
    if (sa || sb) diff(shape(sa, specs.ours), shape(sb, specs.theirs), `${label} запрос`, out)
  }
  const [ra, rb] = [ours.responses as Json, theirs.responses as Json]
  for (const code of ['200', '201', '422']) {
    if ((code in ra) !== (code in rb)) {
      out.push(`${label} ответ ${code}: ${code in ra ? 'лишний' : 'нет'}`)
      continue
    }
    if (!(code in ra)) continue
    const [ca, cb] = [(ra[code] as Json).content as Json | undefined, (rb[code] as Json).content as Json | undefined]
    const media = [ca, cb].map(c => Object.keys(c ?? {}).sort().join(', '))
    if (media[0] !== media[1]) out.push(`${label} ответ ${code}: типы ${media[0]} ≠ ${media[1]}`)
    const [sa, sb] = [jsonSchemaOf(ca), jsonSchemaOf(cb)]
    if (sa || sb) diff(shape(sa, specs.ours), shape(sb, specs.theirs), `${label} ответ ${code}`, out)
  }
  // имена схем, на которые операция опирается (по ним интерфейс импортирует типы)
  const names = (op: Json, spec: Json) => [...refsOf(op, spec)].sort()
  const [na, nb] = [names(ours, specs.ours), names(theirs, specs.theirs)]
  if (JSON.stringify(na) !== JSON.stringify(nb)) {
    out.push(`${label} схемы: лишние [${na.filter(n => !nb.includes(n)).join(', ')}], нет [${nb.filter(n => !na.includes(n)).join(', ')}]`)
  }
  return out
}
