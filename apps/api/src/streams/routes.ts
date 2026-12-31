// HTTP раздела: GET /api/stream — SSE открытой вкладки (service/app/brewery/router.py). Только для вошедших.
// Заголовки — как у Python: Cache-Control: no-cache и X-Accel-Buffering: no (nginx не копит поток).
import type { Readable } from 'node:stream'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser, viewerOf } from '../auth'
import { breweryState } from '../brewery'
import * as service from './service'

// тело ответа — поток, а не JSON: схема ответа только описывает его для /docs
const EVENTS = z.custom<Readable>().meta({ type: 'string' })

export interface StreamOptions {
  /** Пинг, мс (в тестах — короче). */
  pingMs?: number
}

export const streamRoutes: FastifyPluginAsyncZod<StreamOptions> = async (app, options) => {
  const { deps } = app

  app.get('/stream', {
    onRequest: requireUser,
    schema: {
      tags: ['состояние'],
      summary: 'SSE: `state` — Snapshot, `event` — BrewEvent, `brew` — {id} варки, которая изменилась, `notice` — новое уведомление',
      response: { 200: { description: 'Поток событий', content: { 'text/event-stream': { schema: EVENTS } } } },
    },
  }, async (request, reply) => {
    const viewer = viewerOf(request)
    const state = await breweryState(deps, viewer)
    // отключение вкладки Fastify замечает сам и разрушает поток (отписка и таймер — в destroy)
    void reply
      .type('text/event-stream; charset=utf-8')
      .header('Cache-Control', 'no-cache')
      .header('X-Accel-Buffering', 'no')
    return service.openStream(deps, viewer, options.pingMs, state)
  })
}
