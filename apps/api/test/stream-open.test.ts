// Открытие потока SSE (streams/service.ts): подписка — до чтения снимка, событие во время открытия не теряется и идёт
// после state; закрытая шина и снимок больше предела закрывают поток без ошибки. Без базы и сети.
import type { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createEventBus } from '../src/events'
import { MAX_BUFFER_BYTES, openStream } from '../src/streams/service'

const viewer = { id: 'u1' } as never

/** Всё, что поток успел отдать. */
function collect(stream: Readable) {
  const box = { text: '', closed: false, error: undefined as unknown }
  stream.on('data', (chunk: Buffer) => {
    box.text += chunk.toString()
  })
  stream.on('close', () => {
    box.closed = true
  })
  stream.on('error', (e) => {
    box.error = e
  })
  return box
}

const tick = () => new Promise(resolve => setImmediate(resolve))

describe('открытие потока SSE', () => {
  it('событие, опубликованное пока читается снимок, приходит после state по порядку', async () => {
    const events = createEventBus()
    let resolve!: (v: unknown) => void
    const stream = openStream({ events }, viewer, 60_000, () => new Promise((r) => {
      resolve = r
    }))
    const out = collect(stream)
    events.publish('u1', { type: 'event', data: { kind: 'alert' } })
    events.publish('u1', { type: 'brew', data: { id: 'b1' } })
    await tick()
    expect(out.text).toBe('retry: 2000\n\n')
    resolve({ online: true })
    await tick()
    expect(out.text).toBe('retry: 2000\n\nevent: state\ndata: {"online":true}\n\nevent: event\ndata: {"kind":"alert"}\n\nevent: brew\ndata: {"id":"b1"}\n\n')
    events.publish('u1', { type: 'notice', data: {} })
    await tick()
    expect(out.text.endsWith('event: notice\ndata: {}\n\n')).toBe(true)
    stream.destroy()
    events.close()
  })

  it('шина уже закрыта (остановка) — поток закрывается сразу, без ошибки', async () => {
    const events = createEventBus()
    events.close()
    const stream = openStream({ events }, viewer, 60_000, () => Promise.resolve({ online: false }))
    const out = collect(stream)
    await tick()
    expect(out.closed).toBe(true)
    expect(out.error).toBeUndefined()
  })

  it('снимок больше предела буфера — поток закрывается, без ошибки; вкладка переподключится сама', async () => {
    const events = createEventBus()
    const stream = openStream({ events }, viewer, 60_000, () => Promise.resolve({ big: 'x'.repeat(MAX_BUFFER_BYTES + 10) }))
    const out = collect(stream)
    await tick()
    await tick()
    expect(out.closed).toBe(true)
    expect(out.error).toBeUndefined()
    events.close()
  })
})
