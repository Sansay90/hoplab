// Прореживание показаний температуры (план, раздел 4): пивоварня пишет точку раз в 2 с — ~15 000 строк за варочный
// день, за год у активного пивовара — миллионы. Графику варки месячной давности поминутно достаточно: показания
// старше READINGS_KEEP_DAYS сводятся к одной точке в минуту.
//
// Остаётся первая точка минуты (по времени, при равенстве — по id), отдельно по каждой партии и по показаниям без
// партии: настоящая точка, а не среднее (статус и шаг программы не усредняются); начало варки остаётся ровно на месте,
// а сетка выходит ровной — точка в начале каждой минуты. Повтор ничего не удаляет: в минуте уже одна точка, и она
// первая (поздняя запись хаба в уже прореженную минуту уйдёт следующим проходом). Свежее — не трогается (граница — по
// целой минуте), как и показания партий моложе READINGS_KEEP_DAYS, с открытым варочным днём или идущей программой.
// Проход идёт только по суткам, где показания есть (следующие — одним шагом по индексу, пустые промежутки
// перескакиваются), удаляет порциями по THIN_BATCH строк, каждая — своя короткая транзакция с lock_timeout и
// statement_timeout; на остановке работа бросается между порциями и доделывается следующим проходом.
import { BACKGROUND } from '../../db'
import type { Bounds } from '../../db'
import type { Deps } from '../../deps'
import * as q from './queries'

/** Сколько дней показания хранятся как есть. */
export const READINGS_KEEP_DAYS = 30
/** Сколько строк удаляет одна порция. */
const THIN_BATCH = 5000
const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

export interface ThinOptions {
  /** Остановка. */
  signal?: AbortSignal
  /** Порция, строк (тесты). */
  batch?: number
  bounds?: Bounds
}

/** Проредить показания старше READINGS_KEEP_DAYS на момент now. Вернуть, сколько удалено. */
export async function thinReadings(deps: Pick<Deps, 'db'>, now: Date, options: ThinOptions = {}) {
  const { signal, batch = THIN_BATCH, bounds = BACKGROUND } = options
  const cutoff = new Date(Math.floor((now.getTime() - READINGS_KEEP_DAYS * DAY_MS) / MINUTE_MS) * MINUTE_MS)
  let deleted = 0
  for (const deviceId of await q.deviceIds(deps.db)) {
    let first = await q.firstReading(deps.db, deviceId, null, cutoff)
    while (first) {
      const from = new Date(Math.floor(first.getTime() / DAY_MS) * DAY_MS)
      const to = new Date(Math.min(from.getTime() + DAY_MS, cutoff.getTime()))
      for (let done = batch; done === batch;) {
        if (signal?.aborted) return deleted
        done = await q.thinWindow(deps.db, deviceId, from, to, cutoff, batch, bounds)
        deleted += done
      }
      first = await q.firstReading(deps.db, deviceId, to, cutoff)
    }
  }
  return deleted
}
