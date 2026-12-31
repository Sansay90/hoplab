// Помощник тестов, которые смотрят в документ OpenAPI (docs, auth, errors).
type Json = Record<string, unknown>

const resolve = (spec: Json, ref: string) => ref.slice(2).split('/').reduce((o, k) => (o as Json)[k] as Json, spec) as Json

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
