// SQL прореживания показаний температуры: пивоварни со старыми показаниями и удаление лишних точек окном по времени.
// Прав и HTTP здесь нет.
import { lt, min, sql } from 'drizzle-orm'
import { readings } from '../../db/schema'
import type { Db } from '../../db'

/** Пивоварни, у которых есть показания раньше before, и самое раннее из них. */
export async function oldReadings(db: Db, before: Date) {
  const rows = await db.select({ deviceId: readings.deviceId, first: min(readings.at) }).from(readings)
    .where(lt(readings.at, before)).groupBy(readings.deviceId)
  return rows.flatMap(r => (r.first ? [{ deviceId: r.deviceId, first: r.first }] : []))
}

/** Проредить показания пивоварни deviceId за [from, to): в каждой минуте — отдельно по партии (и без партии) —
 *  остаётся первое показание, остальные удаляются. Показания партий, начатых не раньше young, не трогаются. Один
 *  оператор — своя короткая транзакция; повтор ничего не удаляет. Вернуть, сколько удалено. */
export async function thinWindow(db: Db, deviceId: string, from: Date, to: Date, young: Date) {
  const result = await db.execute(sql`
    delete from readings where id in (
      select id from (
        select r.id, row_number() over (partition by r.brew_id, date_trunc('minute', r.at) order by r.at, r.id) as n
        from readings r
        where r.device_id = ${deviceId} and r.at >= ${from} and r.at < ${to}
          and (r.brew_id is null or not exists (select 1 from brews b where b.id = r.brew_id and b.started_at >= ${young}))
      ) ranked
      where ranked.n > 1
    )`)
  // драйвер для нескольких команд отдаёт массив результатов; здесь команда одна
  return (Array.isArray(result) ? result : [result]).reduce((sum, r) => sum + (r.rowCount ?? 0), 0)
}
