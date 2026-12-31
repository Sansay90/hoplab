// Смысл раздела: поток SSE открытой вкладки (service/app/brewery/router.py, /stream; streams.py). Поток — читаемый
// Node-stream: сообщения шины пользователя и пинг раз в pingMs, чтобы прокси не рвали молчащее соединение. Остановка
// шины (app.close()) уничтожает поток сразу, отключение вкладки — отписывает её и гасит таймер; вкладка, которая не
// читает, дольше MAX_BUFFER_BYTES не ждёт — соединение закрывается. Знает про HTTP только формат
// кадров text/event-stream.
import { Readable } from 'node:stream'
import type { Viewer } from '../auth'
import type { Deps } from '../deps'
import type { BusMessage } from '../events'

/** Через сколько вкладке переподключаться после обрыва (retry в потоке), мс. */
export const RETRY_MS = 2000
/** Пинг по умолчанию, мс. */
export const PING_MS = 15_000
/** Сколько байт может ждать у вкладки, которая не читает. Больше — соединение закрывается, вкладка переподключится сама
 *  (retry) и получит свежее состояние; без предела медленный клиент копит буфер в памяти процесса. */
export const MAX_BUFFER_BYTES = 1024 * 1024

/** Кадр события: event: <тип>, data: <json>. */
const frame = (message: BusMessage) => `event: ${message.type}\ndata: ${JSON.stringify(message.data)}\n\n`

/** Поток для вкладки пользователя viewer; state — снимок его пивоварни: первый кадр сразу после retry (как у Python:
 *  открытая и переподключившаяся вкладка сразу видит свежее состояние). Подписка оформляется до чтения снимка: что
 *  опубликовано, пока он читается, копится (не больше MAX_BUFFER_BYTES) и уходит после него по порядку — retry, state,
 *  накопленное; так событие во время открытия не теряется и не обгоняет состояние. */
export function openStream(deps: Pick<Deps, 'events'>, viewer: Viewer, pingMs = PING_MS,
  state?: () => Promise<unknown>): Readable {
  // очистка готова до любого шага, который может закрыть поток (шина уже закрыта, переполнение буфера)
  const cleanup: { timer?: NodeJS.Timeout; unsubscribe?: () => void } = {}
  const stream = new Readable({
    read() {
      // кадры кладёт шина и таймер, читателя просят только забирать
    },
    destroy(error, callback) {
      clearInterval(cleanup.timer)
      cleanup.unsubscribe?.()
      callback(error)
    },
  })
  /** Кадр во вкладку; не читает и копит больше MAX_BUFFER_BYTES — закрываем соединение. */
  const write = (chunk: string) => {
    if (stream.destroyed) return
    if (stream.readableLength + Buffer.byteLength(chunk) > MAX_BUFFER_BYTES) {
      stream.destroy()
      return
    }
    stream.push(chunk)
  }
  // пока читается снимок, сообщения шины ждут здесь; null — снимок отдан, пишем сразу
  const early: { frames: string[] | null; bytes: number } = { frames: [], bytes: 0 }
  cleanup.unsubscribe = deps.events.subscribe(viewer.id, {
    send: (message) => {
      const chunk = frame(message)
      if (!early.frames) return write(chunk)
      early.bytes += Buffer.byteLength(chunk)
      if (early.bytes > MAX_BUFFER_BYTES) stream.destroy()
      else early.frames.push(chunk)
    },
    close: () => stream.destroy(), // остановка: не ждём вкладку, которая не дочитывает буфер
  })
  write(`retry: ${RETRY_MS}\n\n`)
  const flush = () => {
    const frames = early.frames ?? []
    early.frames = null
    for (const chunk of frames) write(chunk)
  }
  if (state) {
    state().then(
      (data) => {
        write(frame({ type: 'state', data }))
        flush()
      },
      () => stream.destroy(),
    )
  } else {
    flush()
  }
  if (!stream.destroyed) {
    cleanup.timer = setInterval(() => write(': ping\n\n'), pingMs)
    cleanup.timer.unref() // таймер не держит процесс
  }
  return stream
}
