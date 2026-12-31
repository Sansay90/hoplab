// WebSocket /api/agent — вход агентов пивоварен. Токен (Authorization: Bearer …) проверяется ещё до upgrade:
// неверный — 403, и агент (link.py) пишет «проверьте AGENT_TOKEN», а не переподключается молча. Дальше соединение
// ведёт хаб (hub.ts). Остановка приложения (app.close) сначала останавливает хаб: очередь записи дописывается,
// агентам — код 1001. HTTP-маршруты пивоварни (/state, /history, команды) — при достройке шага 6.
import websocket from '@fastify/websocket'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { agentByToken } from './agents'
import type { AgentRow } from './agents'

/** Самое большое сообщение агента; состояние — единицы КБ. */
const MAX_MESSAGE = 4 * 1024 * 1024

const bearer = (header: string | undefined) => (header ?? '').replace(/^Bearer /, '').trim()

export const breweryRoutes: FastifyPluginAsyncZod = async (app) => {
  const { hub } = app.deps
  await app.register(websocket, {
    options: { maxPayload: MAX_MESSAGE },
    preClose: async () => {
      await hub.close()
      app.websocketServer.close()
    },
  })

  // агент, опознанный до upgrade, — обработчику соединения
  const agents = new WeakMap<object, AgentRow>()

  app.get('/agent', {
    websocket: true,
    schema: { hide: true },
    preValidation: async (request, reply) => {
      if (hub.closing) return reply.code(503).send({ detail: 'сервис останавливается' })
      const agent = await agentByToken(app.deps, bearer(request.headers.authorization))
      if (!agent) return reply.code(403).send({ detail: 'агент не опознан' })
      agents.set(request, agent)
    },
  }, async (socket, request) => {
    const agent = agents.get(request)
    if (!agent) {
      socket.close(1008)
      return
    }
    await hub.serve(socket, agent, request.log)
  })
}
