// HTTP и WebSocket раздела «пивоварня» (service/app/brewery/router.py: агенты, состояние, управление; запуск рецепта).
// WebSocket /api/agent — вход агентов: токен (Authorization: Bearer …) проверяется ещё до upgrade, неверный — 403, и
// агент (link.py) пишет «проверьте AGENT_TOKEN», а не переподключается молча; неудачных проверок с адреса и
// одновременных проверок — не больше лимитов (deps.limits), сверх — 429. Дальше соединение ведёт хаб (hub.ts).
// Состояние и команды — своя пивоварня (service.ts), гостю — 401 (ограничения — и гостю, по умолчанию). Подписка
// вкладок и push на хаб (watch.ts) живёт, пока живёт приложение. Остановка приложения сначала останавливает хаб:
// очередь записи дописывается, агентам — код 1001.
import websocket from '@fastify/websocket'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser, viewerOf } from '../auth'
import { TooMany } from '../errors'
import { brewEventSchema, okSchema, readingsSchema } from '../schemas'
import { agentByToken } from './agents'
import type { AgentRow } from './agents'
import {
  ackQuery, additionParams, confirmQuery, flowSchema, historyQuery, limitsSchema, manualSchema, onOffSchema, settingsUpdateSchema, snapshotSchema,
  startRecipeQuery,
} from './schemas'
import * as service from './service'
import { watchHub } from './watch'

/** Самое большое сообщение агента; состояние — единицы КБ. */
const MAX_MESSAGE = 4 * 1024 * 1024
const STATE = 'состояние'
const CONTROL = 'управление'
const ok = { 200: okSchema }

const bearer = (header: string | undefined) => (header ?? '').replace(/^Bearer /, '').trim()

/** batchForStart — проверка партии для «Запустить» со страницы партии (раздел партий, передаёт buildApp). */
export interface BreweryRoutesOptions { batchForStart: service.BatchForStart }

export const breweryRoutes: FastifyPluginAsyncZod<BreweryRoutesOptions> = async (app, options) => {
  const { deps } = app
  const { hub, limits } = deps
  await app.register(websocket, {
    options: { maxPayload: MAX_MESSAGE },
    preClose: async () => {
      await hub.close()
      app.websocketServer.close()
    },
  })
  const unwatch = watchHub(deps)
  app.addHook('onClose', async () => unwatch())

  // агент, опознанный до upgrade, — обработчику соединения
  const agents = new WeakMap<object, AgentRow>()

  app.get('/agent', {
    websocket: true,
    schema: { hide: true },
    preValidation: async (request, reply) => {
      if (hub.closing) return reply.code(503).send({ detail: 'сервис останавливается' })
      if (limits.agentFailsByIp.wait(request.ip) > 0) throw new TooMany('слишком много неудачных подключений — подождите')
      if (!limits.agentHandshakes.enter(request.ip)) throw new TooMany('слишком много подключений сразу — подождите')
      if (!await limits.agentHandshakesAll.acquire()) {
        limits.agentHandshakes.leave(request.ip)
        throw new TooMany('сервис занят подключениями агентов — подождите')
      }
      try {
        const agent = await agentByToken(deps, bearer(request.headers.authorization))
        if (!agent) {
          limits.agentFailsByIp.add(request.ip)
          return reply.code(403).send({ detail: 'агент не опознан' })
        }
        agents.set(request, agent)
      } finally {
        limits.agentHandshakes.leave(request.ip)
        limits.agentHandshakesAll.release()
      }
    },
  }, async (socket, request) => {
    const agent = agents.get(request)
    if (!agent) {
      socket.close(1008)
      return
    }
    await hub.serve(socket, agent, request.log)
  })

  // ── состояние ───────────────────────────────────────────────────────────────

  app.get('/state', {
    onRequest: requireUser,
    schema: { tags: [STATE], summary: 'Get State', response: { 200: snapshotSchema } },
  }, request => service.breweryState(deps, viewerOf(request)))

  app.get('/history', {
    onRequest: requireUser,
    schema: {
      tags: [STATE], summary: 'Точки графика [unix-время, °C, цель °C]', querystring: historyQuery, response: { 200: readingsSchema },
    },
  }, request => service.breweryHistory(deps, viewerOf(request), request.query.minutes))

  app.get('/events', {
    onRequest: requireUser,
    schema: { tags: [STATE], summary: 'Недавние события, новые первыми', response: { 200: z.array(brewEventSchema) } },
  }, request => service.breweryEvents(deps, viewerOf(request)))

  app.get('/limits', {
    schema: { tags: [STATE], summary: 'Ограничения пивоварни; гостю и без пивоварни — по умолчанию', response: { 200: limitsSchema } },
  }, request => service.breweryLimits(deps, request.viewer))

  // ── управление ──────────────────────────────────────────────────────────────

  app.post('/power', {
    onRequest: requireUser, schema: { tags: [CONTROL], summary: 'Power', body: onOffSchema, response: ok },
  }, request => service.breweryCommand(deps, viewerOf(request), 'power', { on: request.body.on }))

  app.post('/manual', {
    onRequest: requireUser, schema: { tags: [CONTROL], summary: 'Задать ручной режим', body: manualSchema, response: ok },
  }, request => service.breweryCommand(deps, viewerOf(request), 'manual', request.body))

  app.post('/start', {
    onRequest: requireUser, schema: { tags: [CONTROL], summary: 'Старт / продолжить', response: ok },
  }, request => service.breweryCommand(deps, viewerOf(request), 'run', { run: true }))

  app.post('/pause', {
    onRequest: requireUser, schema: { tags: [CONTROL], summary: 'Pause', response: ok },
  }, request => service.breweryCommand(deps, viewerOf(request), 'run', { run: false }))

  app.post('/pump', {
    onRequest: requireUser, schema: { tags: [CONTROL], summary: 'Pump', body: onOffSchema, response: ok },
  }, request => service.breweryCommand(deps, viewerOf(request), 'pump', { on: request.body.on }))

  app.post('/flow', {
    onRequest: requireUser, schema: { tags: [CONTROL], summary: 'Flow', body: flowSchema, response: ok },
  }, request => service.breweryCommand(deps, viewerOf(request), 'flow', { level: request.body.level }))

  app.post('/settings', {
    onRequest: requireUser,
    schema: { tags: [CONTROL], summary: 'Калибровка и компенсация кипения', body: settingsUpdateSchema, response: ok },
  }, request => service.breweryCommand(deps, viewerOf(request), 'settings', {
    calibration: request.body.calibration ?? null, boilCompensation: request.body.boilCompensation ?? null,
  }))

  app.post('/alert/confirm', {
    onRequest: requireUser,
    schema: { tags: [CONTROL], summary: 'Подтвердить подсказку пивоварни', querystring: confirmQuery, response: ok },
  }, async (request) => {
    await service.checkPushAction(deps, viewerOf(request), request.query)
    return service.breweryCommand(deps, viewerOf(request), 'confirmAlert', {})
  })

  app.post('/additions/:minutes/ack', {
    onRequest: requireUser,
    schema: {
      tags: [CONTROL], summary: 'Закладка сделана — снять напоминание', params: additionParams, querystring: ackQuery, response: ok,
    },
  }, async (request) => {
    await service.checkPushAction(deps, viewerOf(request), request.query)
    return service.breweryCommand(deps, viewerOf(request), 'ackAddition', { minutes: request.params.minutes },
      { notFound: 'такой закладки не ждём' })
  })

  app.post('/recipe/start', {
    onRequest: requireUser,
    schema: { tags: ['рецепты'], summary: 'Запустить рецепт пивоварни', querystring: startRecipeQuery, response: ok },
  }, request => service.startRecipe(deps, viewerOf(request), request.query.brew, options.batchForStart))
}
