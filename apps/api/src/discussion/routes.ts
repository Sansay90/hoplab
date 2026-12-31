// HTTP раздела: комментарии к рецептам и голоса за комментарии (service/app/recipes/router.py, «обсуждение и голоса»).
// Голос за рецепт — в разделе recipes. В документации — тег «рецепты», как у Python.
import type { FastifyRequest } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser } from '../auth'
import type { Viewer } from '../auth'
import { Unauthorized } from '../errors'
import { cidParams, commentBody, commentEditBody, commentSchema, okSchema, ridParams, voteBody, votesSchema } from './schemas'
import * as service from './service'

const TAG = 'рецепты'

function userOf(request: FastifyRequest): Viewer {
  if (request.viewer === null) throw new Unauthorized('войдите')
  return request.viewer
}

export const discussionRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/recipes/:rid/comments', {
    schema: {
      tags: [TAG],
      summary: 'Комментарии к рецепту',
      description: 'Старые первыми; ответ — с parentId (уровень один).',
      params: ridParams,
      response: { 200: z.array(commentSchema) },
    },
  }, request => service.listComments(deps, request.viewer, request.params.rid))

  app.post('/recipes/:rid/comments', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Написать комментарий',
      description: 'Вошедшему; не чаще 5 в минуту и 60 в час.',
      params: ridParams,
      body: commentBody,
      response: { 200: commentSchema },
    },
  }, request => service.addComment(deps, userOf(request), request.params.rid, request.body))

  app.patch('/comments/:cid', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Изменить свой комментарий', params: cidParams, body: commentEditBody, response: { 200: commentSchema } },
  }, request => service.editComment(deps, userOf(request), request.params.cid, request.body.text))

  app.delete('/comments/:cid', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Удалить комментарий',
      description: 'Свой — автору, любой — администратору; с ответами остаётся «комментарий удалён».',
      params: cidParams,
      response: { 200: okSchema },
    },
  }, async (request) => {
    await service.deleteComment(deps, userOf(request), request.params.cid)
    return { ok: true }
  })

  app.put('/comments/:cid/vote', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Голос за комментарий', params: cidParams, body: voteBody, response: { 200: votesSchema } },
  }, request => service.voteComment(deps, userOf(request), request.params.cid, request.body.value))
}
