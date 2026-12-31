// Что хаб рассказывает людям (service/app/main.py: подписка потоков на хаб; push/pusher.py: watch и message):
// состояние и события пивоварни — открытым вкладкам её владельца (поток SSE, state и event), изменения партий —
// «варка изменилась» (brew) их пивоварам, события варки — push на устройства владельца. Владелец — по агенту
// (hub.owner): пока агент пивоварни не подключился после запуска сервиса, он неизвестен — и вкладкам, и push молчим.
import type { Deps } from '../deps'
import { publishBrew } from '../events'
import type { PushNote } from '../push'
import type { HubMessage } from './hub'
import type { BrewEvent } from './protocol'

/** Подсказки пивоварни: заголовок и текст push (ALERTS в pusher.py). */
const ALERTS: Record<string, [string, string]> = {
  malt: ['Засыпьте солод', 'Подтвердите, когда солод будет в корзине'],
  mashEnd: ['Затирание закончено', 'Выньте солодовую корзину и подтвердите'],
}

/** Событие варки → push; null — не беспокоить (message в pusher.py). urgent — висит, пока не нажмут, и звучит заново;
 *  action — кнопка в уведомлении (POST на сервис из сервис-воркера). Нет связи и выключение — только во время варки. */
export function eventPush(ev: BrewEvent, brewing: boolean): PushNote | null {
  switch (ev.kind) {
    case 'alert': {
      const [title, body] = (typeof ev.alert === 'string' && ALERTS[ev.alert]) || ['Нужно подтверждение', ev.text]
      return { title, body, tag: 'alert', urgent: true, action: { title: 'Подтвердить', path: '/api/alert/confirm' } }
    }
    case 'addition': {
      const slot = ev.addition
      if (!slot) return null
      return {
        title: slot.items.length ? `Заложите: ${slot.label}` : 'Время закладки',
        body: slot.minutes ? `За ${slot.minutes} мин до конца кипячения` : 'В конце кипячения',
        tag: `addition-${slot.minutes}`, urgent: true,
        action: { title: 'Заложил', path: `/api/additions/${slot.minutes}/ack` },
      }
    }
    case 'end':
      return { title: 'Программа завершена', body: 'Сусло готово к охлаждению', tag: 'end' }
    case 'error':
      return { title: 'Ошибка пивоварни', body: ev.text, tag: 'problem', urgent: true }
    case 'offline':
      return brewing ? { title: 'Пивоварня не в сети', body: 'Связь пропала во время варки', tag: 'problem', urgent: true } : null
    case 'powerOff':
      return brewing ? { title: 'Пивоварня выключена', body: 'Программа прервана', tag: 'problem', urgent: true } : null
    default:
      return null
  }
}

/** Сообщение хаба → вкладкам и push. */
export function relay(deps: Pick<Deps, 'events' | 'pusher' | 'hub'>, deviceId: string, msg: HubMessage) {
  if (msg.type === 'brew') {
    publishBrew(deps.events, msg.userId, msg.data.id)
    return
  }
  const owner = deps.hub.owner(deviceId)
  if (owner === undefined) return
  deps.events.publish(owner, { type: msg.type, data: msg.data })
  if (msg.type === 'event') {
    const note = eventPush(msg.data, msg.brewing)
    if (note) deps.pusher.notify(owner, note)
  }
}

/** Подписать вкладки и push на хаб; вернуть отписку (buildApp — при остановке приложения). */
export function watchHub(deps: Pick<Deps, 'events' | 'pusher' | 'hub'>) {
  return deps.hub.subscribe((deviceId, msg) => relay(deps, deviceId, msg))
}
