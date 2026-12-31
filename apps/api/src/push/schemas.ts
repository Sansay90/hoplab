// Схемы API подписок Web Push (service/app/push/schemas.py) → OpenAPI.
import { z } from 'zod'

export const pushKeySchema = z.object({
  publicKey: z.string().describe('VAPID-ключ сервера, base64url — applicationServerKey для pushManager.subscribe'),
}).meta({ id: 'PushKey' })

export const pushSubscriptionBody = z.object({
  endpoint: z.string(),
  keys: z.object({ p256dh: z.string(), auth: z.string() }).meta({ id: 'PushKeys' }),
  userAgent: z.string().nullish(),
}).describe('PushSubscription.toJSON() браузера.').meta({ id: 'PushSubscriptionIn' })

export const pushEndpointBody = z.object({ endpoint: z.string() }).meta({ id: 'PushEndpoint' })

export const pushTestSchema = z.object({
  devices: z.int().describe('сколько устройств подписано — на столько и отправлено'),
}).meta({ id: 'PushTest' })
