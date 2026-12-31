// SQL раздела: уведомления на сайте и настройки push. Прав и HTTP здесь нет. Лента комментариев и ответов строится
// живьём: join с comments, recipes и users — правка комментария и переименование рецепта видны сразу.
import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { brews, comments, notifications, recipes, userAvatars, users } from '../db/schema'
import type { Db, DbOrTx } from '../db/client'

export type Kind = 'comment' | 'reply' | 'brew'

export interface NoticeRow {
  id: string
  userId: string
  kind: Kind
  actorId: string | null
  recipeId: string | null
  commentId: string | null
  brewId: string | null
  data: Record<string, unknown>
}

export type NewNoticeRow = Omit<NoticeRow, 'id'>

/** По одной, в порядке списка: порядок строк в RETURNING многострочной вставки стандарт не обещает, а уведомлений за раз — 1–2. */
export async function insertNotices(db: DbOrTx, rows: NewNoticeRow[]): Promise<NoticeRow[]> {
  const saved: NoticeRow[] = []
  for (const row of rows) {
    const [created] = await db.insert(notifications).values(row).returning()
    if (created) saved.push({ ...created, kind: created.kind as Kind })
  }
  return saved
}

/** Комментарий остался пустым в ветке — уведомления о нём больше не нужны. */
export async function deleteNoticesOfComment(db: DbOrTx, commentId: string) {
  await db.delete(notifications).where(eq(notifications.commentId, commentId))
}

/** Кто из пользователей не выключил push нужного вида: комментарии и ответы — pushComments, напоминания — pushBrews. */
export async function usersWantingPush(db: DbOrTx, userIds: string[], kind: 'comments' | 'brews') {
  if (!userIds.length) return new Set<string>()
  const column = kind === 'brews' ? users.pushBrews : users.pushComments
  const rows = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, userIds), eq(column, true)))
  return new Set(rows.map(row => row.id))
}

/** Свои уведомления: о варках — все, об обсуждении — о рецептах, которые пользователю видны. Правило видимости —
 *  то же, что canViewAs в access.ts (опубликованный или свой); получателей уведомления выбирает по нему discussion. */
const mine = (userId: string) => and(
  eq(notifications.userId, userId),
  or(eq(notifications.kind, 'brew'), eq(recipes.visibility, 'public'), eq(recipes.userId, userId)),
)

export async function listNotices(db: Db, userId: string, limit: number) {
  return db.select({
    id: notifications.id,
    kind: notifications.kind,
    createdAt: notifications.createdAt,
    readAt: notifications.readAt,
    actorId: notifications.actorId,
    recipeId: notifications.recipeId,
    commentId: notifications.commentId,
    brewId: notifications.brewId,
    data: notifications.data,
    recipeName: recipes.name,
    commentText: comments.text,
    actorName: users.name,
    actorAvatarVersion: users.avatarVersion,
    actorHasAvatar: sql<boolean>`exists (select 1 from ${userAvatars} where ${userAvatars.userId} = ${users.id})`,
    brewName: brews.name,
  }).from(notifications)
    .leftJoin(recipes, eq(recipes.id, notifications.recipeId))
    .leftJoin(comments, eq(comments.id, notifications.commentId))
    .leftJoin(users, eq(users.id, notifications.actorId))
    .leftJoin(brews, eq(brews.id, notifications.brewId))
    .where(mine(userId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
}

export async function countUnread(db: Db, userId: string) {
  const [row] = await db.select({ n: count() }).from(notifications)
    .leftJoin(recipes, eq(recipes.id, notifications.recipeId))
    .where(and(mine(userId), isNull(notifications.readAt)))
  return row?.n ?? 0
}

/** Отметить прочитанными: ids — эти (чужие молча пропускаются), null — все. */
export async function markRead(db: Db, userId: string, ids: string[] | null) {
  const where = [eq(notifications.userId, userId), isNull(notifications.readAt)]
  if (ids !== null) {
    if (!ids.length) return
    where.push(inArray(notifications.id, ids))
  }
  await db.update(notifications).set({ readAt: new Date() }).where(and(...where))
}

export async function pushSettings(db: Db, userId: string) {
  const [row] = await db.select({ pushComments: users.pushComments, pushBrews: users.pushBrews }).from(users).where(eq(users.id, userId))
  return row ?? { pushComments: true, pushBrews: true }
}

/** Не указанное — как было. */
export async function savePushSettings(db: Db, userId: string, patch: { pushComments?: boolean; pushBrews?: boolean }) {
  const set = {
    ...(patch.pushComments === undefined ? {} : { pushComments: patch.pushComments }),
    ...(patch.pushBrews === undefined ? {} : { pushBrews: patch.pushBrews }),
  }
  if (Object.keys(set).length) await db.update(users).set(set).where(eq(users.id, userId))
  return pushSettings(db, userId)
}
