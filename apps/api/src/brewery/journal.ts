// Журнал пивоварни: что пишется в базу от агентов (показания, события) и шов к разделу партий.
//
// ── Шов «журнал пивоварни ↔ партии» (BrewJournal) ────────────────────────────
// Варки с пивоварни — это партии (таблица brews); их правила — в разделе партий (src/brews).
// Хаб не знает правил партий: он зовёт BrewJournal внутри транзакции записи сообщения агента и после commit
// рассылает подписчикам изменения партий ({ type: 'brew' }). Реализация — deviceBrews из раздела партий
// (src/brews/device), её подставляет main.ts в createHub({ brews }). NO_BREWS — «партий нет»: показания и события
// пишутся с brew_id = NULL, сообщения о варках принимаются и ничего не меняют — для тестов хаба без партий. Где это поведение в Python:
//   closeUnknown — hub.py serve() (keep из hello.brewId и hello.brews) → journal.py Journal.close_brews;
//   brewOf       — hub.py Hub._brew (кэши _brews/_foreign не нужны: записи одного агента идут по порядку и
//                  каждая уже в базе к следующей) → journal.py brew_device;
//   started      — hub.py _handle «brewStarted» (чужую партию не подхватывать: brew_owner) → journal.py start_brew
//                  (партия от «Сварить» становится варкой с пивоварни; рецепт — свой или опубликованный;
//                  batch_recipe/plan_of из logbook.py; оборудование пивоварни — equipment.device_id);
//   updated      — hub.py «brewUpdated» → journal.py update_brew (energy_wh);
//   finished     — hub.py «brewFinished» (status вне finished/stopped — stopped) → journal.py finish_brew;
//   eventWritten — journal.py Journal.event (write: у варки сменилось «сейчас» → on_brew) и таймеры варочного
//                  дня по событиям пивоварни (brewday.py brewery_steps/progress, PROGRESS_EVENTS) — шаг 6.
// Транзакция tx — та же, в которой хаб пишет показание или событие: партия и запись — вместе или никак.
// Возвращаемые BrewChange хаб рассылает после commit (в Python — Journal.on_brew → Streams.brew).
import { additionSlotSchema } from '@hoplab/core'
import type { Deps } from '../deps'
import type { Tx } from '../db'
import type { BrewEvent, BrewFinished, BrewStarted, BrewUpdated } from './protocol'
import { latestEvents, readingsSince } from './queries'

/** Пивоварня, от которой пришло сообщение: её id, владелец и агент. */
export interface DeviceRef {
  id: string
  userId: string
  agentId: string
}

/** Партия изменилась (уже в базе): кому сказать и какая. */
export interface BrewChange {
  userId: string
  brewId: string
}

export interface BrewJournal {
  /** hello: варки пивоварни, о которых агент уже не знает, не идут — закрыть как прерванные (at). keep — id варок,
   *  которые агент ещё ведёт или о которых не дослал записи: их конец, может быть, в пути. */
  closeUnknown(tx: Tx, device: DeviceRef, keep: ReadonlySet<string>, at: Date): Promise<BrewChange[]>
  /** id варки из сообщения агента → id партии этой пивоварни для brew_id показания или события; чужая, несуществующая
   *  или не id — null. Зовётся на каждое событие и на каждый id варки в пачке показаний. */
  brewOf(tx: Tx, device: DeviceRef, brewId: string | null | undefined): Promise<string | null>
  /** Запущена программа: новая партия или партия от «Сварить» становится варкой с пивоварни. Повтор — без дублей. */
  started(tx: Tx, device: DeviceRef, msg: BrewStarted): Promise<BrewChange[]>
  /** Раз в 30 с во время варки: расход электричества. */
  updated(tx: Tx, device: DeviceRef, msg: BrewUpdated): Promise<BrewChange[]>
  /** Конец программы или выключение. */
  finished(tx: Tx, device: DeviceRef, msg: BrewFinished): Promise<BrewChange[]>
  /** Событие записано в партию brewId: шаг, подсказка, конец — у партии сменилось «сейчас». */
  eventWritten(tx: Tx, device: DeviceRef, brewId: string, event: BrewEvent): Promise<BrewChange[]>
}

const none = async () => []

/** Партий ещё нет (до достройки шага 6): записи — без партии, сообщения о варках ничего не меняют. */
export const NO_BREWS: BrewJournal = Object.freeze({
  closeUnknown: none,
  brewOf: async () => null,
  started: none,
  updated: none,
  finished: none,
  eventWritten: none,
})

export const fromUnix = (seconds: number) => new Date(seconds * 1000)
const toUnix = (at: Date) => at.getTime() / 1000

/** Точки графика пивоварни за последние seconds: [unix-время, °C, цель °C] по времени (GET /api/history). */
export async function history({ db }: Pick<Deps, 'db'>, deviceId: string | null, seconds: number) {
  if (!deviceId) return []
  const rows = await readingsSince(db, deviceId, new Date(Date.now() - seconds * 1000))
  return rows.map(r => [toUnix(r.at), r.temp, r.target] as [number, number, number | null])
}

/** Событие пивоварни для API (BrewEvent, event_view в logbook.py): вид, текст, время и известные поля из data — на
 *  месте, null, если их нет или они не той формы (как ключи модели у Python). Вид — открытый словарь протокола: у
 *  перенесённых варок есть и прежний start. */
export function eventView(e: { at: Date; kind: string; text: string; data: Record<string, unknown> | null }) {
  const d = e.data ?? {}
  const addition = additionSlotSchema.safeParse(d.addition)
  return {
    kind: e.kind, text: e.text, at: toUnix(e.at),
    alert: typeof d.alert === 'string' ? d.alert : null,
    step: typeof d.step === 'number' && Number.isInteger(d.step) ? d.step : null,
    addition: addition.success ? addition.data : null,
  }
}

const RECENT_EVENTS = 200

/** Недавние события пивоварни, новые первыми (GET /api/events). */
export async function recentEvents({ db }: Pick<Deps, 'db'>, deviceId: string | null, limit = RECENT_EVENTS) {
  if (!deviceId) return []
  const rows = await latestEvents(db, deviceId, limit)
  return rows.map(eventView)
}
