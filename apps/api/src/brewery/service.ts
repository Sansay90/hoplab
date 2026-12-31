// Пивоварня того, кто спрашивает (service/app/brewery/control.py, Brewery; маршруты — router.py): её состояние, график,
// события, ограничения и команды через агента. Пивоварня пользователя — та, которой управляет сайт (пока она у него
// одна — последняя заведённая); нет её или агент ни разу не подключался — состояние «не в сети», ограничения — по
// умолчанию, команды — 503. Чужая пивоварня не видна: снимок и команды берутся только по своей.
import type { Viewer } from '../auth'
import type { Deps } from '../deps'
import { Conflict } from '../errors'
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

/** Кнопка из push привязана к пивоварне, подсказке или варке: не совпало с текущим — 409, команда не уходит (старое
 *  уведомление не подтвердит новую подсказку, а с другого аккаунта — чужую пивоварню). Без привязки — ничего. */
export async function checkPushAction(deps: Ctx, viewer: Viewer, ref: { device?: string; alert?: string; brew?: string }) {
  if (ref.device === undefined && ref.alert === undefined && ref.brew === undefined) return
  const device = await deviceOf(deps, viewer)
  if (ref.device !== undefined && ref.device !== device) throw new Conflict('кнопка — от другой пивоварни: откройте приложение')
  const snap = deps.hub.snapshot(device)
  if (ref.alert !== undefined && snap.alert !== ref.alert) throw new Conflict('пивоварня ждёт уже другого подтверждения — откройте приложение')
  if (ref.brew !== undefined && snap.brewId !== ref.brew) throw new Conflict('закладка — от другой варки: откройте приложение')
}

/** Старт со страницы партии: в пивоварне должна быть программа этой партии. Две вкладки загрузили партии А и Б —
 *  «Запустить» во вкладке А запустил бы Б, загруженную последней; какая партия загружена, сервис знает из снимка
 *  агента (`deviceRecipe.brewId` — партия программы, которую агент записал в пивоварню). Другая или неизвестная
 *  (рецепт сменили в Smart Life) — 409, команда не уходит. Без связи снимок старый — решает сама команда (503).
 *  Без партии — ничего не проверяем. */
export async function checkLoadedBrew(deps: Ctx, viewer: Viewer, brew: string | undefined) {
  if (brew === undefined) return
  const snap = deps.hub.snapshot(await deviceOf(deps, viewer))
  if (!snap.online) return
  if (snap.deviceRecipe?.brewId !== brew) throw new Conflict('в пивоварню загружена программа другой партии — загрузите эту заново')
}

/** Команда своей пивоварне через агента: 400 — неверные данные, 404 — нет такого (options.notFound), 502 / 504 —
 *  пивоварня не подтвердила или не ответила, 503 — агента нет на связи. */
export async function breweryCommand<N extends CommandName>(deps: Ctx, viewer: Viewer, name: N, args: CommandArgs<N>,
  options: RunOptions = {}) {
  return runCommand(deps.hub, await deviceOf(deps, viewer), name, args, options)
}
