// HTTP журнала варок (service/app/brewery/router.py, «журнал варок»), в том числе загрузка программы партии в
// пивоварню (POST /brews/{bid}/upload).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser, viewerOf } from '../../auth'
import { okSchema, readingsSchema } from '../../schemas'
import {
  brewDetailSchema, brewInSchema, brewParams, brewSummarySchema, entryEditSchema, entryInSchema, entryOutSchema, entryParams,
  listQuery,
} from './schemas'
import * as service from './service'

const TAG = 'варки'

export const logbookRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/brews', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Свои варки, новые первыми',
      description: 'recipe — только варки по этому рецепту, phase — только в этой фазе (brewday — варочный день идёт).',
      querystring: listQuery,
      response: { 200: z.array(brewSummarySchema) },
    },
  }, request => service.listBrews(deps, viewerOf(request), request.query))

  app.post('/brews', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Сварить — новая партия по рецепту',
      description: 'По рецепту, который виден: свой или опубликованный. Партия получает рецепт, пересчитанный под объём и '
        + 'эффективность оборудования (snapshot), и план по нему.',
      body: brewInSchema,
      response: { 200: brewDetailSchema },
    },
  }, request => service.createBrew(deps, viewerOf(request), request.body))

  app.get('/brews/:bid', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Варка: рецепт партии, план, шаги варочного дня, записи журнала и события пивоварни',
      params: brewParams,
      response: { 200: brewDetailSchema },
    },
  }, request => service.getBrew(deps, viewerOf(request), request.params.bid))

  app.get('/brews/:bid/readings', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Температура варки с пивоварни: [unix-время, °C, цель °C]',
      params: brewParams,
      response: { 200: readingsSchema },
    },
  }, request => service.brewReadings(deps, viewerOf(request), request.params.bid))

  app.post('/brews/:bid/upload', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Загрузить программу партии в пивоварню',
      description: 'Программа рецепта партии с её id: запущенная, она идёт варкой в эту партию.',
      params: brewParams,
      response: { 200: okSchema },
    },
  }, request => service.uploadBatch(deps, viewerOf(request), request.params.bid))

  app.post('/brews/:bid/finish', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Закончить варочный день',
      description: 'Дальше брожение. Пока идёт программа пивоварни — нельзя (409): день ведёт она.',
      params: brewParams,
      response: { 200: brewDetailSchema },
    },
  }, request => service.finishBrew(deps, viewerOf(request), request.params.bid))

  app.delete('/brews/:bid', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Удалить варку',
      description: 'С журналом, температурой и событиями; идущую на пивоварне — нельзя.',
      params: brewParams,
      response: { 200: okSchema },
    },
  }, async (request) => {
    await service.deleteBrew(deps, viewerOf(request), request.params.bid)
    return { ok: true }
  })

  app.post('/brews/:bid/entries', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Запись в журнал варки',
      description: 'Замер (value: плотность — SG, pH, объём — л, температура — °C), веха или заметка (text).',
      params: brewParams,
      body: entryInSchema,
      response: { 200: entryOutSchema },
    },
  }, request => service.addEntry(deps, viewerOf(request), request.params.bid, request.body))

  app.patch('/brews/:bid/entries/:eid', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Изменить запись', params: entryParams, body: entryEditSchema, response: { 200: entryOutSchema } },
  }, request => service.editEntry(deps, viewerOf(request), request.params.bid, request.params.eid, request.body))

  app.delete('/brews/:bid/entries/:eid', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Удалить запись', params: entryParams, response: { 200: okSchema } },
  }, async (request) => {
    await service.removeEntry(deps, viewerOf(request), request.params.bid, request.params.eid)
    return { ok: true }
  })
}
