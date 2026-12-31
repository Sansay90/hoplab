// HTTP раздела: рецепты, фото, избранное, голоса за рецепты (service/app/recipes/router.py). Обсуждение — отдельный раздел.
import { recipeSchema } from '@hoplab/core'
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser, viewerOf } from '../auth'
import { IMAGE_TYPES, PHOTO_MAX_BYTES } from '../photos'
import { acceptRawBody } from '../raw-body'
import { okSchema, voteBodySchema, votesSchema } from '../schemas'
import {
  listQuery, photoFileQuery, photoSchema, photoUploadQuery, pidParams, recipeDetailSchema, recipeSummarySchema,
  ridParams, savedRecipeSchema, visibilityBodySchema,
} from './schemas'
import * as service from './service'

const TAG = 'рецепты'
/** Тело рецепта: у Python-сервиса предела нет, а Fastify по умолчанию берёт 1 МиБ; ставим столько, сколько пропускает
 *  nginx (client_max_body_size в deploy/nginx.conf — 12m). */
const RECIPE_BODY_LIMIT = 12 * 1024 * 1024
const TOO_BIG = `фото больше ${PHOTO_MAX_BYTES / 1024 / 1024} МБ`
const BINARY = z.custom<Buffer>().meta({ type: 'string', format: 'binary' })

export const recipeRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/recipes', {
    schema: {
      tags: [TAG],
      summary: 'Опубликованные рецепты и свои, недавно изменённые первыми',
      description: 'mine — только свои, favorites — только избранные, author — рецепты пивовара по нику.',
      querystring: listQuery,
      response: { 200: z.array(recipeSummarySchema) },
    },
  }, request => service.listRecipes(deps, request.viewer, { ...request.query, author: request.query.author ?? undefined }))

  app.get('/recipes/:rid', {
    schema: {
      tags: [TAG],
      summary: 'Рецепт: свой или опубликованный; meta — автор и что можно тому, кто спрашивает',
      params: ridParams,
      response: { 200: recipeDetailSchema },
    },
  }, request => service.recipeDetail(deps, request.viewer, request.params.rid))

  app.post('/recipes', {
    onRequest: requireUser,
    bodyLimit: RECIPE_BODY_LIMIT,
    schema: { tags: [TAG], summary: 'Создать рецепт', body: recipeSchema, response: { 200: savedRecipeSchema } },
  }, async request => ({ id: await service.saveRecipe(deps, viewerOf(request), null, request.body) }))

  app.put('/recipes/:rid', {
    onRequest: requireUser,
    bodyLimit: RECIPE_BODY_LIMIT,
    schema: { tags: [TAG], summary: 'Сохранить рецепт', params: ridParams, body: recipeSchema, response: { 200: savedRecipeSchema } },
  }, async request => ({ id: await service.saveRecipe(deps, viewerOf(request), request.params.rid, request.body) }))

  app.delete('/recipes/:rid', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Удалить рецепт', params: ridParams, response: { 200: okSchema } },
  }, async (request) => {
    await service.deleteRecipe(deps, viewerOf(request), request.params.rid)
    return { ok: true }
  })

  app.put('/recipes/:rid/visibility', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Опубликовать или снять с публикации',
      description: 'Автор — в обе стороны, публиковать — с подтверждённой почтой; администратор — снять чужой рецепт.',
      params: ridParams,
      body: visibilityBodySchema,
      response: { 200: okSchema },
    },
  }, async (request) => {
    await service.setVisibility(deps, viewerOf(request), request.params.rid, request.body.visibility)
    return { ok: true }
  })

  app.put('/recipes/:rid/favorite', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'В избранное',
      description: 'Любой видимый рецепт, свой тоже; уже в избранном — ничего не меняется.',
      params: ridParams,
      response: { 200: okSchema },
    },
  }, async (request) => {
    await service.setFavorite(deps, viewerOf(request), request.params.rid, true)
    return { ok: true }
  })

  app.delete('/recipes/:rid/favorite', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Из избранного', params: ridParams, response: { 200: okSchema } },
  }, async (request) => {
    await service.setFavorite(deps, viewerOf(request), request.params.rid, false)
    return { ok: true }
  })

  app.put('/recipes/:rid/vote', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Голос за рецепт',
      description: '1 — нравится, −1 — не нравится, 0 — снять; за свой рецепт — нельзя.',
      params: ridParams,
      body: voteBodySchema,
      response: { 200: votesSchema },
    },
  }, request => service.voteRecipe(deps, viewerOf(request), request.params.rid, request.body.value))

  // ── фото пива ───────────────────────────────────────────────────────────────
  app.get('/recipes/:rid/photos', {
    schema: { tags: [TAG], summary: 'Фото пива по рецепту', params: ridParams, response: { 200: z.array(photoSchema) } },
  }, request => service.listPhotos(deps, request.viewer, request.params.rid))

  // тело — сама картинка: свой разбор, любой Content-Type, лимит 10 МБ (413 ещё при чтении тела)
  await app.register(async (scope) => {
    acceptRawBody(scope, PHOTO_MAX_BYTES, TOO_BIG)

    scope.withTypeProvider<ZodTypeProvider>().post('/recipes/:rid/photos', {
      onRequest: requireUser,
      schema: {
        tags: [TAG],
        summary: 'Добавить фото пива',
        description: 'Тело — сама картинка, JPEG, PNG или WebP, до 10 МБ (интерфейс заранее уменьшает её). '
          + 'credit — автор и лицензия, если фото чужое.',
        consumes: [...IMAGE_TYPES],
        params: ridParams,
        querystring: photoUploadQuery,
        body: BINARY.optional(),
        response: { 200: photoSchema },
      },
    }, async (request) => {
      const image: unknown = request.body
      return service.addPhoto(deps, viewerOf(request), request.params.rid, Buffer.isBuffer(image) ? image : Buffer.alloc(0), request.query.credit ?? undefined)
    })
  })

  app.get('/photos/:pid', {
    schema: {
      tags: [TAG],
      summary: 'Фото — сама картинка',
      params: pidParams,
      querystring: photoFileQuery,
      response: { 200: { description: 'Картинка', content: Object.fromEntries(IMAGE_TYPES.map(type => [type, { schema: BINARY }])) } },
    },
  }, async (request, reply) => {
    const { type, data } = await service.photoImage(deps, request.viewer, request.params.pid, request.query.thumb)
    // фото не меняется — у нового снимка новый id
    return reply
      .type(type)
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .send(data)
  })

  app.delete('/photos/:pid', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Удалить фото', params: pidParams, response: { 200: okSchema } },
  }, async (request) => {
    await service.deletePhoto(deps, viewerOf(request), request.params.pid)
    return { ok: true }
  })
}
