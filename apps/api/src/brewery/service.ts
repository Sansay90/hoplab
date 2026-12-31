// Пивоварня того, кто спрашивает (service/app/brewery/control.py, Brewery; маршруты — router.py): её состояние, график,
// события, ограничения и команды через агента. Пивоварня пользователя — та, которой управляет сайт (пока она у него
// одна — последняя заведённая); нет её или агент ни разу не подключался — состояние «не в сети», ограничения — по
// умолчанию, команды — 503. Чужая пивоварня не видна: снимок и команды берутся только по своей.
import type { Viewer } from '../auth'
import type { Deps } from '../deps'
import { runCommand } from './control'
import type { RunOptions } from './control'
import { currentDevice, limitsOf } from './devices'
import { history, recentEvents } from './journal'
import type { CommandArgs, CommandName } from './protocol'

type Ctx = Pick<Deps, 'db' | 'hub'>

/** Пивоварня пользователя или null. */
const deviceOf = (deps: Pick<Deps, 'db'>, viewer: Viewer | null) => (viewer ? currentDevice(deps, viewer.id) : Promise.resolve(null))

/** Состояние своей пивоварни (GET /state, первый кадр потока SSE). */
export async function breweryState(deps: Ctx, viewer: Viewer) {
  return deps.hub.snapshot(await deviceOf(deps, viewer))
}

/** Точки графика своей пивоварни за minutes минут. */
export async function breweryHistory(deps: Ctx, viewer: Viewer, minutes: number) {
  return history(deps, await deviceOf(deps, viewer), minutes * 60)
}

/** Недавние события своей пивоварни, новые первыми; известные поля — на месте (null, если нет), как у Python. */
export async function breweryEvents(deps: Ctx, viewer: Viewer) {
  return recentEvents(deps, await deviceOf(deps, viewer))
}

/** Ограничения пивоварни; гостю и без пивоварни — по умолчанию. */
export async function breweryLimits(deps: Ctx, viewer: Viewer | null) {
  return limitsOf(deps, await deviceOf(deps, viewer))
}

/** Команда своей пивоварне через агента: 400 — неверные данные, 404 — нет такого (options.notFound), 502 / 504 —
 *  пивоварня не подтвердила или не ответила, 503 — агента нет на связи. */
export async function breweryCommand<N extends CommandName>(deps: Ctx, viewer: Viewer, name: N, args: CommandArgs<N>,
  options: RunOptions = {}) {
  return runCommand(deps.hub, await deviceOf(deps, viewer), name, args, options)
}
