// Смысл раздела: оборудование пивовара — всё, на чём и чем он варит, бродит, меряет и разливает (спецификация —
// service/app/brewery/equipment.py; виды и их параметры — каталог в @hoplab/core).
//
// Варочные системы — кастрюля или котёл, автоматическая пивоварня, Easy Brew Connect — с объёмом партии,
// эффективностью, испарением и объёмом котла: на них варят, одна из них — основная (её цифры идут в новые рецепты и
// расчёт воды). Первая добавленная система — основная; основную удалили — основной становится самая ранняя из
// оставшихся. У прочего — свои параметры (props). У всего — заметки. Пивоварню, которую завёл агент, оборудованием
// делает attachDevice; пока она привязана, это оборудование не удалить. Сайт управляет одной пивоварней
// пользователя — последней заведённой: связь и калибровка — у её оборудования.
import {
  catalogView, checkParams, HEATED, InvalidEquipmentError, isSystem, kindOf, programWatts,
} from '@hoplab/core'
import { z } from 'zod'
import { canManageEquipment } from '../access'
import type { Viewer } from '../auth'
import type { DbOrTx, Tx } from '../db'
import { Conflict, Invalid, NotFound } from '../errors'
import { parseId } from '../ids'
import * as q from './queries'
import type { EquipmentRow, EquipmentValues } from './queries'
import type { EquipmentIn, EquipmentNew, EquipmentView } from './schemas'

export type Equipment = EquipmentRow
/** Что нужно сервису от зависимостей; db — пул или транзакция вызывающего (хаб зовёт нас внутри своей). */
type Store = { db: DbOrTx }

const MAX = 100
const NAME_MAX = 60
const NOTES_MAX = 2000

const NOT_FOUND = 'оборудование не найдено'

/** Длина в знаках (кодовых точках), как len() у Python, а не в единицах UTF-16. */
const length = (value: string) => [...value].length

function checkName(name: string) {
  const trimmed = name.trim()
  if (!trimmed) throw new Invalid('назовите оборудование')
  if (length(trimmed) > NAME_MAX) throw new Invalid(`название длиннее ${NAME_MAX} знаков — сократите`)
  return trimmed
}

function checkNotes(notes: string | null | undefined) {
  const trimmed = (notes ?? '').trim()
  if (length(trimmed) > NOTES_MAX) throw new Invalid(`заметки длиннее ${NOTES_MAX} знаков — сократите`)
  return trimmed || null
}

const num = (value: unknown) => typeof value === 'number' ? value : null

/** Название, заметки и параметры по виду (checkParams из core): чужое для вида или вне пределов — 400. */
function valuesOf(kind: string, input: EquipmentIn): EquipmentValues {
  const name = checkName(input.name)
  const notes = checkNotes(input.notes)
  try {
    const { columns, props } = checkParams(kind, {
      volume: input.volume, efficiency: input.efficiency, evaporation: input.evaporation, kettle: input.kettle,
    }, input.props)
    return {
      name, notes, volume: num(columns.volume), efficiency: num(columns.efficiency), evaporation: num(columns.evaporation),
      kettle: num(columns.kettle), props,
    }
  } catch (e) {
    if (e instanceof InvalidEquipmentError) throw new Invalid(e.message)
    throw e
  }
}

/** Оборудование для API; controlled — id пивоварни, которой управляет сайт. Вида уже нет в каталоге — видно как
 *  «Другое» (вид остаётся прежним: его сохранённое не теряется). */
function view(e: Equipment, controlled: string | null): EquipmentView {
  const k = kindOf(e.kind) ?? kindOf('other')!
  return {
    id: e.id, name: e.name, kind: e.kind, category: k.category, system: k.system,
    connected: e.deviceId !== null, controlled: e.deviceId !== null && e.deviceId === controlled,
    main: e.main, volume: e.volume, efficiency: e.efficiency, evaporation: e.evaporation, kettle: e.kettle,
    props: e.props as EquipmentView['props'], notes: e.notes, watts: null,
  }
}

// Мощность читается только из полей watts пауз, кипячения и нагрева: посторонний невалидный ключ в снимке
// (mash[0].temp, boil.minutes…) её не теряет, а не целое или не число — это «не задана» (как условие в queries.ts).
const power = z.object({ watts: z.int().nullish().catch(null) }).catch({ watts: null })
const wattsSource = z.object({ mash: z.array(power).catch([]), boil: power, heat: power })

/** Мощность из рецепта партии или null, если нигде не задана. */
export function wattsOf(batchRecipe: unknown) {
  const parsed = wattsSource.safeParse(batchRecipe)
  return parsed.success ? programWatts(parsed.data) : null
}

/** Мощность ТЭНа последней партии на каждом оборудовании с ТЭНом — подставить в следующую «Сварить». */
async function lastWatts(deps: Store, rows: Equipment[]) {
  const ids = rows.filter(e => (HEATED as string[]).includes(e.kind)).map(e => e.id)
  const out = new Map<string, NonNullable<ReturnType<typeof programWatts>>>()
  for (const { equipmentId, batchRecipe } of await q.lastBatchRecipes(deps.db, ids)) {
    const watts = wattsOf(batchRecipe)
    if (equipmentId && watts) out.set(equipmentId, watts)
  }
  return out
}

/** Каталог оборудования: группы, виды и их параметры — для всех, и для гостя тоже. */
export function kinds() {
  return catalogView()
}

/** Оборудование пользователя: основное первым, остальное — по порядку добавления. */
export async function listEquipment(deps: Store, viewer: Viewer): Promise<EquipmentView[]> {
  const rows = await q.listByUser(deps.db, viewer.id)
  const controlled = await q.controlledDeviceId(deps.db, viewer.id)
  const watts = await lastWatts(deps, rows)
  return rows.map(e => ({ ...view(e, controlled), watts: watts.get(e.id) ?? null }))
}

export async function createEquipment(deps: Store, viewer: Viewer, input: EquipmentNew): Promise<EquipmentView> {
  const row = await q.create(deps.db, viewer.id, input.kind, () => valuesOf(input.kind, input), isSystem(input.kind), MAX)
  if (row === 'full') throw new Conflict(`оборудования уже ${MAX} — удалите ненужное`)
  return view(row, await q.controlledDeviceId(deps.db, viewer.id))
}

/** Вид оборудования не меняется. */
export async function updateEquipment(deps: Store, viewer: Viewer, eid: string, input: EquipmentIn): Promise<EquipmentView> {
  const current = await ownEquipment(deps, viewer, eid)
  const row = await q.update(deps.db, viewer.id, current.id, valuesOf(current.kind, input))
  if (!row) throw new NotFound(NOT_FOUND)
  return view(row, await q.controlledDeviceId(deps.db, viewer.id))
}

export async function makeMainEquipment(deps: Store, viewer: Viewer, eid: string): Promise<EquipmentView> {
  const current = await ownEquipment(deps, viewer, eid)
  if (!isSystem(current.kind)) throw new Invalid('основной бывает только варочная система: на ней варят')
  const row = await q.makeMain(deps.db, viewer.id, current.id)
  if (!row) throw new NotFound(NOT_FOUND)
  return view(row, await q.controlledDeviceId(deps.db, viewer.id))
}

export async function deleteEquipment(deps: Store, viewer: Viewer, eid: string) {
  const current = await ownEquipment(deps, viewer, eid)
  const result = await q.remove(deps.db, viewer.id, current.id)
  if (result === 'not_found') throw new NotFound(NOT_FOUND)
  if (result === 'connected') throw new Conflict('пивоварня подключена к сайту — сначала отвяжите её')
}

// ── для других разделов ───────────────────────────────────────────────────────

/** Оборудование пользователя по id из адреса или тела; чужое, мусорный id или нет такого — NotFound. */
export async function ownEquipment(deps: Store, viewer: Viewer, eid: string): Promise<Equipment> {
  const id = parseId(eid)
  const found = id ? await q.byId(deps.db, id) : null
  if (!found || !canManageEquipment(viewer, found)) throw new NotFound(NOT_FOUND)
  return found
}

/** Оборудование по id — для подписей и пивоварни партий пользователя userId (чужое не попадает). */
export async function equipmentOfUser(deps: Store, userId: string, ids: string[]): Promise<Equipment[]> {
  return (await q.byIds(deps.db, [...new Set(ids)])).filter(e => canManageEquipment({ id: userId }, e))
}

/** Оборудование, которым стала пивоварня (её партиям — объём, эффективность, испарение); нет — null. */
export function equipmentOfDevice(deps: Store, deviceId: string) {
  return q.byDevice(deps.db, deviceId)
}

/** Основная варочная система пользователя или null (для варки без выбранного оборудования). */
export function mainEquipment(deps: Store, userId: string) {
  return q.mainByUser(deps.db, userId)
}

/** Пивоварня, которой управляет сайт: последняя заведённая; или null. */
export function controlledDevice(deps: Store, userId: string) {
  return q.controlledDeviceId(deps.db, userId)
}

/** Замок на строку владельца до конца транзакции tx: хаб берёт его первым, потом вставляет devices и зовёт
 *  attachDevice — те же замки в том же порядке, что у правок оборудования (иначе две первые подключения одного
 *  владельца блокируют друг друга). */
export function lockEquipmentOwner(tx: Tx, userId: string) {
  return q.lockOwner(tx, userId)
}

/** Пивоварню, которую агент завёл впервые, — в оборудование пивовара (хаб зовёт при первом появлении устройства).
 *  Устройство уже вставлено; deps.db — транзакция хаба: привязка фиксируется и откатывается вместе с устройством.
 *  Устройства нет у этого владельца — ошибка программиста (Error), а не ответ человеку. */
export async function attachDevice(deps: Store, device: { id: string; userId: string; name: string | null }): Promise<Equipment> {
  const row = await q.attachDevice(deps.db, device)
  if (row === 'foreign') throw new Error(`пивоварня ${device.id} не заведена у владельца ${device.userId}`)
  return row
}
