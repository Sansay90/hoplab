// Партии с пивоварни — шов для хаба (шаг 6 плана; спецификация — service/app/brewery/journal.py: start_brew,
// finish_brew, update_brew, close_brews, brew_owner). Хаб зовёт эти функции по сообщениям агента. Каждая принимает пул
// или транзакцию Drizzle: показания и события партии (readings.brew_id, events.brew_id) хаб пишет в той же транзакции,
// где открыл или нашёл партию. Функции возвращают, о какой партии сказать её пивовару (BrewChange) — публикует хаб.
//
// Шаги варочного дня по событиям пивоварни отдельно не отмечаются: текущий шаг считается из событий партии (events с
// brew_id, виды PROGRESS_EVENTS в core) — хабу достаточно записать событие с id партии и сказать о ней (brewOwner).
import { batchRecipe, DEVICE, planOf, recipeSchema } from '@hoplab/core'
import { canView, USER } from '../../access'
import type { Actor } from '../../access'
import type { Db, Tx } from '../../db'
import { parseId } from '../../ids'
import { dropNulls } from '../../recipes'
import * as q from './queries'

/** Пул или транзакция Drizzle. */
export type Conn = Db | Tx

/** Партия изменилась: кому и о какой сказать (поток SSE, событие brew). */
export interface BrewChange { userId: string; brewId: string }

const fromUnix = (seconds: number) => new Date(Math.round(seconds * 1000))

/** Кто такой пивовар для прав на рецепт: canView смотрит только на id. */
const ownerOf = (userId: string): Actor => ({ id: userId, role: USER, emailVerifiedAt: null })

export interface DeviceBrewStart {
  /** Пивоварня, на которой запущена программа. */
  deviceId: string
  /** Владелец агента. */
  userId: string
  /** id варки из сообщения агента: от «Сварить» — это id партии. */
  brewId: string
  name: string
  recipeId?: string | null | undefined
  /** Программа, как она загружена в пивоварню (DeviceRecipe). */
  program?: Record<string, unknown> | null | undefined
  /** Начало, unix-время агента. */
  at: number
}

/** Программа пошла в пивоварне (brewStarted). Повтор после переподключения агента партию не задваивает. Программа от
 *  «Сварить» несёт id партии — варка идёт в неё: партия этого же пивовара, ещё не на другой пивоварне, становится
 *  варкой с пивоварни (start_brew). Иначе партия новая: рецепт привязывается, если он свой или опубликован (из него —
 *  рецепт партии под оборудование пивоварни и план); id чужого личного агент не подставит. null — менять нечего. */
export async function startDeviceBrew(db: Conn, input: DeviceBrewStart): Promise<BrewChange | null> {
  const id = parseId(input.brewId)
  if (!id) return null
  const e = await q.equipmentOfDevice(db, input.deviceId)
  const program = input.program && Object.keys(input.program).length ? input.program : null
  const startedAt = fromUnix(input.at)
  const b = await q.brewForUpdate(db, id)
  if (b) {
    if (b.userId !== input.userId || b.deviceId !== null) return null
    await q.updateBrew(db, id, {
      deviceId: input.deviceId, source: DEVICE, status: 'running', endedAt: null, program, startedAt, equipmentId: e?.id ?? null,
    })
    return { userId: input.userId, brewId: id }
  }
  const rid = input.recipeId ? parseId(input.recipeId) : null
  const found = rid ? await q.recipeById(db, rid) : null
  const r = found && canView(ownerOf(input.userId), found) ? found : null
  const doc = r ? recipeSchema.safeParse(r.doc) : null
  const batch = doc?.success ? batchRecipe(doc.data, e) : null
  await q.insertBrew(db, {
    id, userId: input.userId, deviceId: input.deviceId, source: DEVICE, equipmentId: e?.id ?? null, name: input.name,
    recipeId: r?.id ?? null, program, batchRecipe: batch && dropNulls(batch) as Record<string, unknown>,
    plan: batch && planOf(batch) as Record<string, unknown> | null, status: 'running', startedAt,
  })
  return { userId: input.userId, brewId: id }
}

/** Программа кончилась (brewFinished): идущая варка — завершена (finished) или прервана (остальное — stopped), с
 *  расходом электричества; at — unix-время агента, нет — сейчас (finish_brew). */
export async function finishDeviceBrew(db: Conn, brewId: string,
  input: { status: string; energyWh: number; at?: number | null | undefined }): Promise<BrewChange | null> {
  const id = parseId(brewId)
  const b = id ? await q.brewForUpdate(db, id) : null
  if (!b || b.status !== 'running') return null
  await q.updateBrew(db, b.id, {
    status: input.status === 'finished' ? 'finished' : 'stopped', energyWh: input.energyWh,
    endedAt: input.at ? fromUnix(input.at) : new Date(),
  })
  return { userId: b.userId, brewId: b.id }
}

/** Расход электричества идущей варки (brewUpdated, update_brew). */
export async function updateDeviceBrew(db: Conn, brewId: string, input: { energyWh: number }) {
  const id = parseId(brewId)
  if (id) await q.updateBrew(db, id, { energyWh: input.energyWh })
}

/** Агент поздоровался (hello): идущие варки пивоварни, о которых он уже не знает, не идут — прерваны. keep — id
 *  варок, которые агент ещё ведёт или о которых не дослал записи (close_brews). Вернуть закрытые. */
export async function closeDeviceBrews(db: Conn, deviceId: string, keep: Iterable<string>, at = new Date()): Promise<BrewChange[]> {
  const ids = [...keep].flatMap(k => parseId(k) ?? [])
  return q.stopBrews(db, deviceId, ids, at)
}

/** Чья партия: пивоварня (null — записана вручную или пивоварню убрали) и пивовар; нет такой — null (brew_owner).
 *  Хаб по нему решает, варка ли это этой пивоварни, и кому сказать о событии партии. */
export async function brewOwner(db: Conn, brewId: string) {
  const id = parseId(brewId)
  return id ? q.brewOwner(db, id) : null
}

/** Идущая программа пивоварни — последняя начатая: её id — для readings.brew_id и events.brew_id; нет — null. */
export async function runningDeviceBrew(db: Conn, deviceId: string): Promise<BrewChange | null> {
  const row = await q.runningBrew(db, deviceId)
  return row && { userId: row.userId, brewId: row.id }
}
