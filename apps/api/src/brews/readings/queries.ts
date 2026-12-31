// SQL прореживания показаний температуры: где есть старые показания (по индексу, без обхода таблицы) и удаление
// лишних точек окном по времени, порциями. Прав и HTTP здесь нет.
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm'
import { boundedTransaction } from '../../db'
import type { Bounds, Db } from '../../db'
import { devices, readings } from '../../db/schema'

/** Пивоварни: у показаний она есть всегда (внешний ключ). */
export async function deviceIds(db: Db) {
  return (await db.select({ id: devices.id }).from(devices).orderBy(asc(devices.id))).map(d => d.id)
}

/** Самое раннее показание пивоварни в [from, before) (from нет — с самого начала) — один шаг по индексу
 *  (device_id, at); нет — null. Так проход перескакивает пустые промежутки, а не идёт по каждым суткам. */
export async function firstReading(db: Db, deviceId: string, from: Date | null, before: Date) {
  const [row] = await db.select({ at: readings.at }).from(readings)
    .where(and(eq(readings.deviceId, deviceId), ...(from ? [gte(readings.at, from)] : []), lt(readings.at, before)))
    .orderBy(asc(readings.at)).limit(1)
  return row?.at ?? null
}

/** Удалить не больше limit лишних показаний пивоварни deviceId за [from, to): в каждой минуте — отдельно по партии
 *  (и без партии) — остаётся первое показание. Не трогаются показания партий, начатых не раньше young, партий с
 *  открытым варочным днём и с идущей программой пивоварни. Своя короткая транзакция с пределами; повтор ничего не
 *  удаляет. Вернуть, сколько удалено. */
export async function thinWindow(db: Db, deviceId: string, from: Date, to: Date, young: Date, limit: number, bounds: Bounds) {
  return boundedTransaction(db, async (tx) => {
    const result = await tx.execute(sql`
      delete from readings where id in (
        select id from (
          select r.id, row_number() over (partition by r.brew_id, date_trunc('minute', r.at) order by r.at, r.id) as n
          from readings r
          where r.device_id = ${deviceId} and r.at >= ${from} and r.at < ${to}
            and (r.brew_id is null or not exists (
              select 1 from brews b where b.id = r.brew_id
                and (b.started_at >= ${young} or b.day_ended_at is null or (b.source <> 'manual' and b.status = 'running'))
            ))
        ) ranked
        where ranked.n > 1
        limit ${limit}
      )`)
    // драйвер для нескольких команд отдаёт массив результатов; здесь команда одна
    return (Array.isArray(result) ? result : [result]).reduce((sum, r) => sum + (r.rowCount ?? 0), 0)
  }, bounds)
}
