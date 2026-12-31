// SQL раздела: подписки браузеров на Web Push. Прав и HTTP здесь нет.
import { and, count, desc, eq, inArray } from 'drizzle-orm'
import { pushSubscriptions, users } from '../db/schema'
import type { Db } from '../db/client'

export type Subscription = typeof pushSubscriptions.$inferSelect

/** Сколько устройств у одного человека: телефон, ноутбук, планшет и несколько браузеров — с запасом. Новая подписка
 *  сверх предела вытесняет ту, что дольше всех не подтверждалась (и работа на одно уведомление ограничена). */
const MAX_SUBSCRIPTIONS = 10

export interface NewSubscription {
  userId: string
  endpoint: string
  p256dh: string
  auth: string
  userAgent: string | null
}

/** Подписать устройство. Браузер уже подписан другим пользователем (вошли под другой почтой) — подписка переходит к этому.
 *  Устройств у человека не больше MAX_SUBSCRIPTIONS: лишние самые давние удаляются (под блокировкой пользователя —
 *  две подписки разом не обойдут предел). */
export async function saveSubscription(db: Db, data: NewSubscription) {
  const { endpoint, ...values } = data
  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, data.userId)).for('update')
    await tx.insert(pushSubscriptions).values({ endpoint, ...values })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { ...values, lastSeenAt: new Date() } })
    const mine = await tx.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, data.userId))
      .orderBy(desc(pushSubscriptions.lastSeenAt), desc(pushSubscriptions.id))
    const excess = mine.slice(MAX_SUBSCRIPTIONS).map(row => row.id)
    if (excess.length) await tx.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, excess))
  })
}

export async function deleteSubscription(db: Db, userId: string, endpoint: string) {
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
}

export async function countSubscriptions(db: Db, userId: string) {
  const [row] = await db.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))
  return row?.n ?? 0
}

/** Подписки человека для отправки: не больше MAX_SUBSCRIPTIONS, самые свежие (в базе могут быть и перенесённые сверх предела). */
export async function subscriptionsOf(db: Db, userId: string): Promise<Subscription[]> {
  return db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))
    .orderBy(desc(pushSubscriptions.lastSeenAt)).limit(MAX_SUBSCRIPTIONS)
}

/** Условие «та самая подписка, что прочитали перед отправкой»: id, владелец и ключи не изменились (браузер мог
 *  переподписаться тем же адресом с новыми ключами или перейти к другому человеку, пока запрос был в пути). */
const sameVersion = (sub: Subscription) => and(
  eq(pushSubscriptions.id, sub.id), eq(pushSubscriptions.userId, sub.userId), eq(pushSubscriptions.endpoint, sub.endpoint),
  eq(pushSubscriptions.p256dh, sub.p256dh), eq(pushSubscriptions.auth, sub.auth),
)

/** Удалить прочитанную версию подписки (отозвана push-сервисом или адрес негоден); обновлённую — не трогает. */
export async function deleteSubscriptionVersion(db: Db, sub: Subscription) {
  await db.delete(pushSubscriptions).where(sameVersion(sub))
}

/** Отметить доставку для прочитанной версии подписки. */
export async function touchSubscription(db: Db, sub: Subscription) {
  await db.update(pushSubscriptions).set({ lastSeenAt: new Date() }).where(sameVersion(sub))
}
