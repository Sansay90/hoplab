// Пивоварни пользователей (как service/app/brewery/devices.py): то, что сервису нужно и без агента на связи, —
// модель и ограничения. Заведённая агентом пивоварня сразу становится оборудованием пивовара — функцией раздела
// оборудования (attachDevice) в той же транзакции.
import { DEFAULT_LIMITS } from '@hoplab/core'
import type { Deps } from '../deps'
import type { DbOrTx } from '../db'
import { attachDevice, lockEquipmentOwner } from '../equipment'
import { Forbidden } from '../errors'
import { limitsSchema } from './protocol'
import type { DeviceLimits, Hello } from './protocol'
import { deviceByTuyaId, deviceLimits, inTransaction, insertDeviceIfAbsent, latestDeviceOf } from './queries'
import type { AgentRow, DeviceRow } from './queries'

/** Ограничения по умолчанию — один источник, в core (как DEFAULT_LIMITS в service/app/brewery/hub.py). */
export { DEFAULT_LIMITS }

/** Агент сообщил в hello, какую пивоварню обслуживает: найти или завести её. Forbidden — пивоварня заведена у другого
 *  пользователя. Модель, ограничения и привязку к агенту у заведённой ранее пивоварни хаб пишет своей очередью
 *  (helloDevice), после записей прежнего соединения. Возвращает и отметку последней записанной записи агента. */
export async function resolveDevice({ db }: Pick<Deps, 'db'>, agent: AgentRow, hello: Hello): Promise<DeviceRow> {
  const { tuyaId } = hello.device
  const name = hello.device.name || 'Пивоварня'
  // как DeviceStore.attach в devices.py: найти по tuyaId или завести; новая — сразу оборудование пивовара. Замки —
  // в порядке раздела оборудования: сначала строка владельца, потом devices и equipment (attachDevice). Два первых
  // hello одновременно: insert … on conflict do nothing ждёт чужую вставку, проигравший перечитывает
  const row = await inTransaction(db, async (tx): Promise<DeviceRow> => {
    await lockEquipmentOwner(tx, agent.userId)
    const created = await insertDeviceIfAbsent(tx, {
      userId: agent.userId, agentId: agent.id, tuyaId, name, model: hello.model ?? null, limits: hello.limits ?? null,
    })
    if (created) {
      await attachDevice({ db: tx }, { id: created, userId: agent.userId, name })
      return { id: created, userId: agent.userId, agentSession: null, agentSeq: 0, created: true }
    }
    const found = await deviceByTuyaId(tx, tuyaId)
    if (!found) throw new Error(`пивоварня ${tuyaId} не записалась и не нашлась`)
    return { ...found, created: false }
  })
  if (row.userId !== agent.userId) throw new Forbidden(`пивоварня ${tuyaId} принадлежит другому пользователю`)
  return row
}

/** Ограничения пивоварни: сохранённые от агента, иначе — по умолчанию (и гостю, и без пивоварни). */
export async function limitsOf({ db }: { db: DbOrTx }, deviceId: string | null | undefined): Promise<DeviceLimits> {
  const saved = deviceId ? limitsSchema.safeParse(await deviceLimits(db, deviceId)) : undefined
  return saved?.success ? saved.data : { ...DEFAULT_LIMITS }
}

/** Пивоварня пользователя, которой управляет сайт (пока она у него одна — последняя заведённая), или null. */
export async function currentDevice({ db }: Pick<Deps, 'db'>, userId: string): Promise<string | null> {
  return await latestDeviceOf(db, userId) ?? null
}
