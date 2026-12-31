// HTTP раздела: комментарии к рецептам и голоса за комментарии (service/app/recipes/router.py, «обсуждение и голоса»).
// Голос за рецепт — в разделе recipes. В документации — тег «рецепты», как у Python.
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser, viewerOf } from '../auth'
import { okSchema, voteBodySchema, votesSchema } from '../schemas'
import { cidParams, commentBody, commentEditBody, commentSchema, ridParams } from './schemas'
import * as service from './service'

const TAG = 'рецепты'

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
  }, request => service.addComment(deps, viewerOf(request), request.params.rid, request.body))

  app.patch('/comments/:cid', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Изменить свой комментарий', params: cidParams, body: commentEditBody, response: { 200: commentSchema } },
  }, request => service.editComment(deps, viewerOf(request), request.params.cid, request.body.text))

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
    await service.deleteComment(deps, viewerOf(request), request.params.cid)
    return { ok: true }
  })

  app.put('/comments/:cid/vote', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Голос за комментарий', params: cidParams, body: voteBodySchema, response: { 200: votesSchema } },
  }, request => service.voteComment(deps, viewerOf(request), request.params.cid, request.body.value))
}
