// Прореживание показаний температуры (план, раздел 4): пивоварня пишет точку раз в 2 с — ~15 000 строк за варочный
// день, за год у активного пивовара — миллионы. Графику варки месячной давности поминутно достаточно: показания
// старше READINGS_KEEP_DAYS сводятся к одной точке в минуту.
//
// Остаётся первая точка минуты (по времени, при равенстве — по id), отдельно по каждой партии и по показаниям без
// партии: настоящая точка, а не среднее (статус и шаг программы не усредняются); начало варки остаётся ровно на месте,
// а сетка выходит ровной — точка в начале каждой минуты. Повтор ничего не удаляет: в минуте уже одна точка, и она
// первая. Свежее — не трогается (граница — по целой минуте), как и показания партий моложе READINGS_KEEP_DAYS.
// Удаление — окнами по суткам на пивоварню, каждое окно — своя короткая транзакция (не держит ни таблицу, ни запись
// показаний хабом); на остановке работа бросается между окнами и доделывается следующим проходом.
import type { Deps } from '../../deps'
import * as q from './queries'

/** Сколько дней показания хранятся как есть. */
export const READINGS_KEEP_DAYS = 30
const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

/** Проредить показания старше READINGS_KEEP_DAYS на момент now; signal — остановка. Вернуть, сколько удалено. */
export async function thinReadings(deps: Pick<Deps, 'db'>, now: Date, signal?: AbortSignal) {
  const cutoff = new Date(Math.floor((now.getTime() - READINGS_KEEP_DAYS * DAY_MS) / MINUTE_MS) * MINUTE_MS)
  let deleted = 0
  for (const { deviceId, first } of await q.oldReadings(deps.db, cutoff)) {
    for (let from = Math.floor(first.getTime() / DAY_MS) * DAY_MS; from < cutoff.getTime(); from += DAY_MS) {
      if (signal?.aborted) return deleted
      const to = new Date(Math.min(from + DAY_MS, cutoff.getTime()))
      deleted += await q.thinWindow(deps.db, deviceId, new Date(from), to, cutoff)
    }
  }
  return deleted
}
