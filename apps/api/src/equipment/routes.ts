// HTTP раздела: оборудование пивовара (service/app/brewery/router.py, «оборудование»).
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { requireUser, viewerOf } from '../auth'
import { okSchema } from '../schemas'
import { categorySchema, equipmentInSchema, equipmentNewSchema, equipmentParams, equipmentSchema } from './schemas'
import * as service from './service'

const TAG = 'оборудование'

export const equipmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { deps } = app

  app.get('/equipment/kinds', {
    schema: { tags: [TAG], summary: 'Каталог оборудования: группы, виды и их параметры', response: { 200: z.array(categorySchema) } },
  }, () => service.kinds())

  app.get('/equipment', {
    onRequest: requireUser,
    schema: { tags: [TAG], summary: 'Оборудование', description: 'Основное первым.', response: { 200: z.array(equipmentSchema) } },
  }, request => service.listEquipment(deps, viewerOf(request)))

  app.post('/equipment', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Добавить оборудование',
      description: 'Первая варочная система — основная; не больше 100.',
      body: equipmentNewSchema,
      response: { 200: equipmentSchema },
    },
  }, request => service.createEquipment(deps, viewerOf(request), request.body))

  app.put('/equipment/:eid', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Изменить оборудование',
      description: 'Вид не меняется.',
      params: equipmentParams,
      body: equipmentInSchema,
      response: { 200: equipmentSchema },
    },
  }, request => service.updateEquipment(deps, viewerOf(request), request.params.eid, request.body))

  app.put('/equipment/:eid/main', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Сделать основным',
      description: 'Только варочную систему (400).',
      params: equipmentParams,
      response: { 200: equipmentSchema },
    },
  }, request => service.makeMainEquipment(deps, viewerOf(request), request.params.eid))

  app.delete('/equipment/:eid', {
    onRequest: requireUser,
    schema: {
      tags: [TAG],
      summary: 'Удалить оборудование',
      description: 'Пивоварню, привязанную к сайту, — нельзя (409).',
      params: equipmentParams,
      response: { 200: okSchema },
    },
  }, async (request) => {
    await service.deleteEquipment(deps, viewerOf(request), request.params.eid)
    return { ok: true }
  })
}
