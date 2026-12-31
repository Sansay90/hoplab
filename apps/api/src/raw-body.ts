// Тело запроса — сама картинка: свой разбор любого Content-Type с лимитом (тип проверяется по сигнатуре файла, а не
// по заголовку). Больше лимита — 413 с русским текстом ещё при чтении тела: по Content-Length и по ходу чтения;
// накопленное при отказе освобождается сразу, остаток тела дочитывается без накопления.
import type { FastifyInstance } from 'fastify'
import { AppError } from './errors'

/** Вызывать в своей области (`app.register(async scope => …)`): и JSON, и text/plain здесь — тоже просто байты. */
export function acceptRawBody(scope: Pick<FastifyInstance, 'addContentTypeParser' | 'removeAllContentTypeParsers'>, maxBytes: number, tooBig: string) {
  scope.removeAllContentTypeParsers()
  scope.addContentTypeParser('*', (request, payload, done) => {
    let finished = false
    const finish = (error: Error | null, body?: Buffer) => {
      if (finished) return
      finished = true
      if (error) request.raw.resume() // остаток тела не читаем, но и обрыва клиенту не устраиваем
      done(error, body)
    }
    if (Number(request.headers['content-length'] ?? 0) > maxBytes) return finish(new AppError(tooBig, 413))
    const chunks: Buffer[] = []
    let size = 0
    payload.on('data', (chunk: Buffer) => {
      if (finished) return // отказали или ошибка: остаток тела читаем и выбрасываем, в памяти не копим
      size += chunk.length
      if (size > maxBytes) {
        chunks.length = 0 // накопленное — сразу прочь, не ждём конца тела
        return finish(new AppError(tooBig, 413))
      }
      chunks.push(chunk)
    })
    payload.on('end', () => {
      if (!finished) finish(null, Buffer.concat(chunks))
    })
    payload.on('error', (error: Error) => {
      chunks.length = 0
      finish(error)
    })
  })
}
