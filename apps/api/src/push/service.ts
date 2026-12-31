// Смысл раздела: подписки браузеров на Web Push и проверочное уведомление (service/app/push/router.py, pusher.py).
// Сервер ходит по адресу из подписки, поэтому принимает только push-сервисы браузеров.
import type { Viewer } from '../auth'
import type { Deps } from '../deps'
import { AppError, Invalid } from '../errors'
import { allowedEndpoint } from './endpoint'
import * as q from './queries'
import { guarded } from './safe'

/** Открытый ключ сервера; 503, если ключ VAPID не задан. */
export function publicKey(deps: Pick<Deps, 'pusher'>) {
  const key = deps.pusher.enabled ? deps.pusher.publicKey : null
  if (key === null) throw new AppError('уведомления не настроены на сервере: нет VAPID_PRIVATE_KEY', 503)
  return { publicKey: key }
}

export interface SubscriptionInput {
  endpoint: string
  keys: { p256dh: string; auth: string }
  userAgent?: string | null | undefined
}

/** Invalid — адрес не похож на push-сервис браузера. */
export async function subscribe(deps: Pick<Deps, 'db'>, viewer: Viewer, input: SubscriptionInput) {
  if (!allowedEndpoint(input.endpoint)) throw new Invalid('адрес подписки не принадлежит push-сервису браузера')
  await guarded('подписать', viewer.id, () => q.saveSubscription(deps.db, {
    userId: viewer.id, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, userAgent: input.userAgent ?? null,
  }))
}

export async function unsubscribe(deps: Pick<Deps, 'db'>, viewer: Viewer, endpoint: string) {
  await guarded('отписать', viewer.id, () => q.deleteSubscription(deps.db, viewer.id, endpoint))
}

/** Проверочное уведомление на все устройства; devices — на сколько подписано. */
export async function sendTest(deps: Pick<Deps, 'db' | 'pusher'>, viewer: Viewer) {
  publicKey(deps) // 503 без ключа
  const devices = await guarded('посчитать', viewer.id, () => q.countSubscriptions(deps.db, viewer.id))
  const queued = deps.pusher.notify(viewer.id, {
    title: 'Уведомления работают', body: 'Так придут подсказки, закладки и конец программы', tag: 'test',
  })
  if (!queued) throw new AppError('очередь уведомлений занята — повторите через минуту', 503)
  return { devices }
}
