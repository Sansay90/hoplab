// Смысл раздела: поток SSE открытой вкладки (service/app/brewery/router.py, /stream; streams.py). Поток — читаемый
// Node-stream: сообщения шины пользователя и пинг раз в pingMs, чтобы прокси не рвали молчащее соединение. Остановка
// шины (app.close()) закрывает поток, отключение вкладки — отписывает её и гасит таймер. Знает про HTTP только формат
// кадров text/event-stream.
import { Readable } from 'node:stream'
import type { Viewer } from '../auth'
import type { Deps } from '../deps'
import type { BusMessage } from '../events'

/** Через сколько вкладке переподключаться после обрыва (retry в потоке), мс. */
export const RETRY_MS = 2000
/** Пинг по умолчанию, мс. */
export const PING_MS = 15_000

/** Кадр события: event: <тип>, data: <json>. */
const frame = (message: BusMessage) => `event: ${message.type}\ndata: ${JSON.stringify(message.data)}\n\n`

/** Поток для вкладки пользователя viewer. */
export function openStream(deps: Pick<Deps, 'events'>, viewer: Viewer, pingMs = PING_MS): Readable {
  let unsubscribe = () => undefined as void
  const stream = new Readable({
    read() {
      // кадры кладёт шина и таймер, читателя просят только забирать
    },
    destroy(error, callback) {
      clearInterval(timer)
      unsubscribe()
      callback(error)
    },
  })
  stream.push(`retry: ${RETRY_MS}\n\n`)
  // Шаг 6 плана: сразу после retry — свежий state пивоварни пользователя (event: state), как у Python:
  // stream.push(frame({ type: 'state', data: brewery.snapshot(viewer) })).
  unsubscribe = deps.events.subscribe(viewer.id, {
    send: message => void stream.push(frame(message)),
    close: () => void stream.push(null),
  })
  const timer = setInterval(() => void stream.push(': ping\n\n'), pingMs)
  timer.unref() // таймер не держит процесс
  return stream
}
