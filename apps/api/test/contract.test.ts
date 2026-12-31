// Контракт нового API совпадает с контрактом Python-сервиса (apps/web/openapi.json): каждая операция, которая есть у
// обоих, — параметры, тело, ответы, 422, имена схем; компоненты — по именам. Интерфейс получает типы из этого файла
// (nuxt-open-fetch), так что расхождение здесь — ошибка типов в интерфейсе.
import { describe, expect, it } from 'vitest'
import { buildOpenApi } from '../src/openapi'
import { PYTHON_SPEC, compareOperation, diff, operationOf, operationsOf, refsOf, shape } from './contract-lib'
import type { Json } from './contract-lib'

/** Операции Python-сервиса, которых в новом API ещё нет (с шага 6 — ни одной). Операция появилась в новом API — тест
 *  красный, пока её не уберут отсюда: список не протухает. */
const NOT_YET: string[] = []

/** Операции нового API, которых нет у Python: «метод путь» → причина. */
const EXTRA: Record<string, string> = {}

/** Осознанные расхождения с Python: сообщение расхождения начинается с ключа → причина. */
const KNOWN_DIFFERENCES: Record<string, string> = {
  // ревью шага 6, п. 1: старое уведомление не должно подтвердить новую подсказку, закладку другой варки или пивоварню
  // другого аккаунта — адрес кнопки несёт пивоварню и что подтверждаем, маршрут сверяет и отвечает 409
  'post /api/alert/confirm параметр query:device': 'кнопка из push привязана к пивоварне, подсказке и варке (необязательные параметры; интерфейс зовёт без них)',
  'post /api/alert/confirm параметр query:alert': 'кнопка из push привязана к пивоварне, подсказке и варке (необязательные параметры; интерфейс зовёт без них)',
  'post /api/alert/confirm ответ 422': 'у маршрута появились параметры адреса — их проверка описана как у всех (422)',
  'post /api/alert/confirm схемы': 'у маршрута появились параметры адреса — их проверка описана как у всех (422)',
  'post /api/additions/{minutes}/ack параметр query:device': 'кнопка из push привязана к пивоварне, подсказке и варке (необязательные параметры; интерфейс зовёт без них)',
  'post /api/additions/{minutes}/ack параметр query:brew': 'кнопка из push привязана к пивоварне, подсказке и варке (необязательные параметры; интерфейс зовёт без них)',
}

const isKnown = (problem: string) => Object.keys(KNOWN_DIFFERENCES).some(key => problem.startsWith(key))

const ours = await buildOpenApi() as Json
const theirs = PYTHON_SPEC
const oursOps = operationsOf(ours)
const theirsOps = operationsOf(theirs)
const shared = oursOps.filter(op => theirsOps.includes(op))

describe('контракт API совпадает с apps/web/openapi.json (Python-сервис)', () => {
  it('операции: каждая операция Python есть в новом API или в NOT_YET; лишних нет, кроме EXTRA', () => {
    const missing = theirsOps.filter(op => !oursOps.includes(op))
    expect(missing.toSorted()).toEqual([...NOT_YET].toSorted())
    expect(oursOps.filter(op => !theirsOps.includes(op) && !(op in EXTRA))).toEqual([])
    expect(Object.keys(EXTRA).filter(op => !oursOps.includes(op))).toEqual([])
  })

  it.each(shared)('%s', (key) => {
    const problems = compareOperation(operationOf(ours, key), operationOf(theirs, key), { ours, theirs }, key)
    expect(problems.filter(p => !isKnown(p))).toEqual([])
  })

  it('компоненты: все имена есть у Python, а схемы с одним именем совпадают по форме', () => {
    const [a, b] = [ours, theirs].map(spec => (spec.components as { schemas: Json }).schemas)
    const problems: string[] = []
    for (const name of Object.keys(a!)) {
      if (!(name in b!)) problems.push(`компонента ${name}: нет у Python`)
      else diff(shape({ $ref: `#/components/schemas/${name}` }, ours), shape({ $ref: `#/components/schemas/${name}` }, theirs), `компонента ${name}`, problems)
    }
    expect(problems.filter(p => !isKnown(p))).toEqual([])
  })

  it('компоненты, нужные общим операциям, есть в обоих файлах поровну', () => {
    const used = (spec: Json) => [...new Set(shared.flatMap(op => [...refsOf(operationOf(spec, op), spec)]))].sort()
    expect(used(ours)).toEqual(used(theirs))
  })

  it('вывод детерминирован: компоненты по алфавиту, два запуска — один текст', async () => {
    const names = Object.keys((ours.components as { schemas: Json }).schemas)
    expect(names).toEqual(names.toSorted())
    expect(JSON.stringify(await buildOpenApi())).toBe(JSON.stringify(ours))
  })

  it('KNOWN_DIFFERENCES не протухают: у каждой записи есть что гасить', () => {
    const all = [
      ...shared.flatMap(key => compareOperation(operationOf(ours, key), operationOf(theirs, key), { ours, theirs }, key)),
    ]
    for (const key of Object.keys(KNOWN_DIFFERENCES)) expect(all.some(p => p.startsWith(key)), key).toBe(true)
  })

  it('сравнение не пустое: оно видит required, перечисление, «может быть null», default и имена', () => {
    const spec = {}
    const base = { type: 'object', properties: { a: { type: 'string' }, k: { type: 'string', enum: ['x'] } }, required: ['a'] }
    const check = (other: unknown) => {
      const out: string[] = []
      diff(shape(base, spec), shape(other, spec), 'x', out)
      return out
    }
    expect(check(base)).toEqual([])
    expect(check({ ...base, required: [] })).toHaveLength(1)
    expect(check({ ...base, required: ['a', 'k'] })).toHaveLength(1)
    // поле со значением по умолчанию — «всегда есть в типе», как и поле в required
    expect(check({ ...base, properties: { ...base.properties, a: { type: 'string', default: '' } }, required: [] })).toEqual([])
    expect(check({ ...base, properties: { ...base.properties, k: { type: 'string' } } })).toHaveLength(1)
    expect(check({ ...base, properties: { ...base.properties, a: { anyOf: [{ type: 'string' }, { type: 'null' }] } } })).toHaveLength(1)
    expect(check({ ...base, properties: { ...base.properties, a: { type: 'string', nullable: true } } })).toHaveLength(1)
    const ref = { components: { schemas: { A: base } } }
    expect([...refsOf({ x: { $ref: '#/components/schemas/A' } }, ref)]).toEqual(['A'])
  })
})
