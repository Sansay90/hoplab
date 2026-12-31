// Шина событий для открытых вкладок: «опубликовать сообщение пользователю» и «подписаться» (план, раздел 5).
// Сейчас шина живёт в процессе: один процесс, один сервер. Понадобится второй экземпляр API — подставляется другая
// реализация интерфейса (Postgres LISTEN/NOTIFY, Redis), разделы не меняются. Состояние создаёт main.ts и кладёт
// в Deps (events); глобальных шин нет.
//
// Кто что публикует (формат в потоке — event: <type>, data: <json>, см. src/streams/):
//   notice — «новое уведомление» (раздел notifications: announceNotices), data — пустой объект;
//   brew   — «варка изменилась» (шаги 5–6: журнал, планировщик), data — { id } варки;
//   state  — снимок пивоварни (шаг 6: хаб), data — как у Python (Snapshot);
//   event  — событие пивоварни (шаг 6: хаб), data — как у Python (BrewEvent).

export type BusMessage
  = | { type: 'notice'; data: Record<string, never> }
    | { type: 'brew'; data: { id: string } }
    | { type: 'state' | 'event'; data: unknown }

/** Одна открытая вкладка: куда доставить сообщение и как закрыть соединение, когда шина останавливается. */
export interface Subscriber {
  send: (message: BusMessage) => void
  close: () => void
}

export interface EventBus {
  /** Всем вкладкам пользователя; не ждёт и не бросает — сбой одного подписчика не мешает остальным. */
  publish: (userId: string, message: BusMessage) => void
  /** Подписать вкладку; вернуть отписку. На остановленной шине подписчик закрывается сразу. */
  subscribe: (userId: string, subscriber: Subscriber) => () => void
  /** Остановка: все вкладки закрываются, новые подписки не принимаются. Повторный вызов ничего не делает. */
  close: () => void
}

export function createEventBus(): EventBus {
  const subscribers = new Map<string, Set<Subscriber>>()
  let closed = false
  return {
    publish(userId, message) {
      for (const subscriber of [...subscribers.get(userId) ?? []]) {
        try {
          subscriber.send(message)
        } catch {
          // вкладка уже отвалилась — её отписка придёт от самого потока
        }
      }
    },
    subscribe(userId, subscriber) {
      if (closed) {
        subscriber.close()
        return () => undefined
      }
      const own = subscribers.get(userId) ?? new Set<Subscriber>()
      own.add(subscriber)
      subscribers.set(userId, own)
      return () => {
        own.delete(subscriber)
        if (!own.size && subscribers.get(userId) === own) subscribers.delete(userId)
      }
    },
    close() {
      if (closed) return
      closed = true
      const all = [...subscribers.values()].flatMap(own => [...own])
      subscribers.clear()
      for (const subscriber of all) subscriber.close()
    },
  }
}

/** «Новое уведомление» вкладкам пользователя. */
export const publishNotice = (bus: EventBus, userId: string) => bus.publish(userId, { type: 'notice', data: {} })

/** «Варка изменилась» — вкладки перечитают её. */
export const publishBrew = (bus: EventBus, userId: string, brewId: string) =>
  bus.publish(userId, { type: 'brew', data: { id: brewId } })
