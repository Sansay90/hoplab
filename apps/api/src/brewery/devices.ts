// Пивоварни пользователей (как service/app/brewery/devices.py): то, что сервису нужно и без агента на связи, —
// модель и ограничения. Заведённая агентом пивоварня сразу становится оборудованием пивовара (queries.findOrCreateDevice).
import type { Deps } from '../deps'
import { Forbidden } from '../errors'
import { limitsSchema } from './protocol'
import type { DeviceLimits, Hello } from './protocol'
import { deviceLimits, findOrCreateDevice, latestDeviceOf } from './queries'
import type { AgentRow, DeviceRow } from './queries'

/** Пока пивоварня ни разу не подключалась — ограничения Easy Brew, пока единственной модели (agent/recipe.py). */
export const DEFAULT_LIMITS: Readonly<DeviceLimits> = Object.freeze({
  maxSteps: 9, maxAdditions: 9, minTemp: 20, maxTemp: 100, boilTemp: 100.1, minWatts: 100, maxWatts: null, wattsStep: 100,
})

/** Агент сообщил в hello, какую пивоварню обслуживает: найти или завести её. Forbidden — пивоварня заведена у другого
 *  пользователя. Модель, ограничения и привязку к агенту у заведённой ранее пивоварни хаб пишет своей очередью
 *  (helloDevice), после записей прежнего соединения. Возвращает и отметку последней записанной записи агента. */
export async function resolveDevice({ db }: Pick<Deps, 'db'>, agent: AgentRow, hello: Hello): Promise<DeviceRow> {
  const { tuyaId } = hello.device
  const row = await findOrCreateDevice(db, {
    userId: agent.userId, agentId: agent.id, tuyaId, name: hello.device.name || 'Пивоварня', model: hello.model ?? null,
    limits: hello.limits ?? null,
  })
  if (row.userId !== agent.userId) throw new Forbidden(`пивоварня ${tuyaId} принадлежит другому пользователю`)
  return row
}

/** Ограничения пивоварни: сохранённые от агента, иначе — по умолчанию (и гостю, и без пивоварни). */
export async function limitsOf({ db }: Pick<Deps, 'db'>, deviceId: string | null | undefined): Promise<DeviceLimits> {
  const saved = deviceId ? limitsSchema.safeParse(await deviceLimits(db, deviceId)) : undefined
  return saved?.success ? saved.data : { ...DEFAULT_LIMITS }
}

/** Пивоварня пользователя, которой управляет сайт (пока она у него одна — последняя заведённая), или null. */
export async function currentDevice({ db }: Pick<Deps, 'db'>, userId: string): Promise<string | null> {
  return await latestDeviceOf(db, userId) ?? null
}
