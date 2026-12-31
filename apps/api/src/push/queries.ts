// SQL раздела: подписки браузеров на Web Push. Прав и HTTP здесь нет.
import { and, count, eq } from 'drizzle-orm'
import { pushSubscriptions } from '../db/schema'
import type { Db } from '../db/client'

export type Subscription = typeof pushSubscriptions.$inferSelect

export interface NewSubscription {
  userId: string
  endpoint: string
  p256dh: string
  auth: string
  userAgent: string | null
}

/** Подписать устройство. Браузер уже подписан другим пользователем (вошли под другой почтой) — подписка переходит к этому. */
export async function saveSubscription(db: Db, data: NewSubscription) {
  const { endpoint, ...values } = data
  await db.insert(pushSubscriptions).values({ endpoint, ...values })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { ...values, lastSeenAt: new Date() } })
}

export async function deleteSubscription(db: Db, userId: string, endpoint: string) {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
}

export async function countSubscriptions(db: Db, userId: string) {
  const [row] = await db.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))
  return row?.n ?? 0
}

export async function subscriptionsOf(db: Db, userId: string): Promise<Subscription[]> {
  return db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))
}

export async function touchSubscription(db: Db, id: string) {
  await db.update(pushSubscriptions).set({ lastSeenAt: new Date() }).where(eq(pushSubscriptions.id, id))
}
