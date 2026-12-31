// Схемы API подписок Web Push (service/app/push/schemas.py) → OpenAPI.
import { z } from 'zod'

export const pushKeySchema = z.object({
  publicKey: z.string().describe('VAPID-ключ сервера, base64url — applicationServerKey для pushManager.subscribe'),
})

export const pushSubscriptionBody = z.object({
  endpoint: z.string(),
  keys: z.object({ p256dh: z.string(), auth: z.string() }),
  userAgent: z.string().nullish(),
}).describe('PushSubscription.toJSON() браузера.')

export const pushEndpointBody = z.object({ endpoint: z.string() })

export const pushTestSchema = z.object({
  devices: z.int().describe('сколько устройств подписано — на столько и отправлено'),
})

export const okSchema = z.object({ ok: z.boolean() })
