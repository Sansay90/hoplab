// Партии с пивоварни: реализация BrewJournal хаба (brewery/journal.ts) поверх правил партий. Спецификация —
// service/app/brewery/journal.py (start_brew, finish_brew, update_brew, close_brews, event, brew_device) и hub.py
// (_brew, обработка brewStarted / brewUpdated / brewFinished, закрытие варок при hello). Каждая функция — в транзакции
// записи сообщения агента (tx хаба), сначала берёт замок пивоварни; возвращает, о каких партиях сказать их пивоварам
// после commit (BrewChange). Принадлежность партии пивоварне проверяется всегда; повтор любого сообщения безопасен.
//
// Шаги варочного дня по событиям пивоварни отдельно не отмечаются: текущий шаг считается из событий партии (events с
// brew_id, виды PROGRESS_EVENTS в core); хабу достаточно записать событие с id партии — eventWritten скажет о ней.
import { batchRecipe, DEVICE, planOf } from '@hoplab/core'
import { canManageBrew } from '../../access'
import type { BrewChange, BrewJournal, DeviceRef } from '../../brewery'
import type { Tx } from '../../db'
import { equipmentOfDevice } from '../../equipment'
import { parseId } from '../../ids'
import { dropNulls, recipeForAgent } from '../../recipes'
import * as q from './queries'

const fromUnix = (seconds: number) => new Date(Math.round(seconds * 1000))

/** Сообщение агента, как его передаёт хаб (protocol.ts). */
type Msg<K extends 'started' | 'updated' | 'finished'> = Parameters<BrewJournal[K]>[2]

/** id варки из сообщения агента → id партии этой пивоварни (в том числе завершённой: запоздалые показания конца
 *  программы — её) или null: не id, нет такой, чужая или ручная, — запись тогда идёт без партии, как у Python
 *  (hub.py _brew → journal.py brew_device); «текущая идущая» не подставляется. */
async function brewOf(tx: Tx, device: DeviceRef, brewId: string | null | undefined) {
  const id = brewId ? parseId(brewId) : null
  if (!id) return null
  await q.lockDevice(tx, device.id)
  return (await q.brewOfDevice(tx, device.id, id))?.id ?? null
}

/** hello: идущие программы пивоварни, о которых её агент уже не знает, — прерваны в at; keep — id варок, которые агент
 *  ещё ведёт или о которых не дослал записи (close_brews). Конец дня не трогается: конец программы — не конец дня. */
async function closeUnknown(tx: Tx, device: DeviceRef, keep: ReadonlySet<string>, at: Date): Promise<BrewChange[]> {
  await q.lockDevice(tx, device.id)
  return q.stopBrews(tx, device.id, [...keep].flatMap(k => parseId(k) ?? []), at)
}

/** Программа пошла в пивоварне (brewStarted, start_brew). Партия этого пивовара от «Сварить», ещё ни на какой
 *  пивоварне и с идущим варочным днём, становится варкой с пивоварни. Уже наша — повтор, ничего. Закончен день, чужая
 *  или на другой пивоварне — не подхватывается (записи — без партии). Партии нет: программа от «Сварить» (у
 *  программы brewId — этот же id) — значит, партию удалили, заново её не создаём; иначе — автономный запуск: новая
 *  партия, рецепт привязывается, только если он свой или опубликован (из него — рецепт партии под оборудование
 *  пивоварни и план). Два старта с одним id из разных процессов: замок пивоварни и on conflict — партия одна. */
async function started(tx: Tx, device: DeviceRef, msg: Msg<'started'>): Promise<BrewChange[]> {
  const id = parseId(msg.id)
  if (!id) return []
  await q.lockDevice(tx, device.id)
  const program = msg.recipe && Object.keys(msg.recipe).length ? msg.recipe : null
  const startedAt = fromUnix(msg.at)
  const equipment = await equipmentOfDevice({ db: tx }, device.id)
  const existing = await q.lockBrew(tx, id)
  if (existing) {
    if (existing.deviceId !== null || existing.dayEndedAt !== null || !canManageBrew({ id: device.userId }, existing)) return []
    await q.updateBrew(tx, id, {
      deviceId: device.id, source: DEVICE, status: 'running', endedAt: null, program, startedAt, equipmentId: equipment?.id ?? null,
    })
    return [{ userId: device.userId, brewId: id }]
  }
  if (program && program.brewId === msg.id) return []
  const recipe = msg.recipeId ? await recipeForAgent({ db: tx }, device.userId, msg.recipeId) : null
  const batch = recipe ? batchRecipe(recipe.doc, equipment) : null
  const inserted = await q.insertBrew(tx, {
    id, userId: device.userId, deviceId: device.id, source: DEVICE, equipmentId: equipment?.id ?? null, name: msg.name || 'Варка',
    recipeId: recipe?.id ?? null, program, batchRecipe: batch && dropNulls(batch) as Record<string, unknown>,
    plan: batch && planOf(batch) as Record<string, unknown> | null, status: 'running', startedAt,
  })
  return inserted ? [{ userId: device.userId, brewId: id }] : []
}

/** Раз в 30 с во время варки: расход электричества партии этой пивоварни (update_brew). */
async function updated(tx: Tx, device: DeviceRef, msg: Msg<'updated'>): Promise<BrewChange[]> {
  const id = await brewOf(tx, device, msg.id)
  if (!id) return []
  await q.updateBrew(tx, id, { energyWh: msg.energyWh })
  return [{ userId: device.userId, brewId: id }]
}

/** Конец программы или выключение (brewFinished, finish_brew): идущая партия этой пивоварни — завершена (finished) или
 *  прервана (остальное — stopped, как hub.py), с расходом; at — время агента, нет — сейчас. Конец дня не трогается. */
async function finished(tx: Tx, device: DeviceRef, msg: Msg<'finished'>): Promise<BrewChange[]> {
  const id = await brewOf(tx, device, msg.id)
  const b = id ? await q.lockBrew(tx, id) : null
  if (!b || b.status !== 'running') return []
  await q.updateBrew(tx, b.id, {
    status: msg.status === 'finished' ? 'finished' : 'stopped', energyWh: msg.energyWh || 0,
    endedAt: msg.at ? fromUnix(msg.at) : new Date(),
  })
  return [{ userId: b.userId, brewId: b.id }]
}

/** Событие записано в партию brewId (её уже нашёл brewOf): шаг, подсказка, конец — у партии сменилось «сейчас»
 *  (Journal.event → on_brew). */
async function eventWritten(tx: Tx, device: DeviceRef, brewId: string): Promise<BrewChange[]> {
  const id = await brewOf(tx, device, brewId)
  return id ? [{ userId: device.userId, brewId: id }] : []
}

/** Партии для хаба: createHub({ db, brews: deviceBrews }). */
export const deviceBrews: BrewJournal = Object.freeze({ closeUnknown, brewOf, started, updated, finished, eventWritten })
