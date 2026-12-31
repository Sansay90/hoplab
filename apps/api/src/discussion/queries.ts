// SQL раздела: комментарии к рецептам и голоса за них. Прав и HTTP здесь нет. Что должно записаться вместе с
// комментарием (уведомления — раздел notifications), приходит функцией и работает в той же транзакции.
import { and, asc, count, eq, inArray, ne, sql } from 'drizzle-orm'
import { commentVotes, comments, recipes, userAvatars, users } from '../db/schema'
import type { Db, Executor } from '../db/client'

export type CommentRow = typeof comments.$inferSelect

/** Автор комментария: ник и аватар (байты — в user_avatars, версия — в users); почты здесь нет. */
export interface AuthorRow {
  id: string
  name: string | null
  avatarVersion: number
  hasAvatar: boolean
}

const authorColumns = {
  id: users.id,
  name: users.name,
  avatarVersion: users.avatarVersion,
  hasAvatar: sql<boolean>`exists (select 1 from ${userAvatars} where ${userAvatars.userId} = ${users.id})`.as('has_avatar'),
}

export interface Tally {
  likes: number
  dislikes: number
}

export async function commentsOfRecipe(db: Db, recipeId: string) {
  return db.select({ comment: comments, author: authorColumns }).from(comments)
    .innerJoin(users, eq(users.id, comments.userId))
    .where(eq(comments.recipeId, recipeId)).orderBy(asc(comments.createdAt), asc(comments.id))
}

export async function authorOf(db: Db, userId: string): Promise<AuthorRow | null> {
  const [row] = await db.select(authorColumns).from(users).where(eq(users.id, userId))
  return row ?? null
}

/** Комментарий и то, что права знают о его рецепте (кому виден). */
export async function commentWithRecipe(db: Db, id: string) {
  const [row] = await db.select({ comment: comments, recipe: { id: recipes.id, userId: recipes.userId, visibility: recipes.visibility } })
    .from(comments).innerJoin(recipes, eq(recipes.id, comments.recipeId)).where(eq(comments.id, id))
  return row ?? null
}

export async function commentById(db: Db, id: string) {
  const [row] = await db.select().from(comments).where(eq(comments.id, id))
  return row ?? null
}

/** {id комментария: голоса} — сразу по всем. */
export async function tallyOf(db: Pick<Db, 'select'>, ids: string[]) {
  const out = new Map<string, Tally>()
  if (!ids.length) return out
  const rows = await db.select({
    id: commentVotes.commentId,
    likes: sql<number>`count(*) filter (where ${commentVotes.value} > 0)`.mapWith(Number),
    dislikes: sql<number>`count(*) filter (where ${commentVotes.value} < 0)`.mapWith(Number),
  }).from(commentVotes).where(inArray(commentVotes.commentId, ids)).groupBy(commentVotes.commentId)
  for (const row of rows) out.set(row.id, { likes: row.likes, dislikes: row.dislikes })
  return out
}

/** {id комментария: голос этого пользователя}. */
export async function votesOf(db: Db, userId: string, ids: string[]) {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const rows = await db.select({ id: commentVotes.commentId, value: commentVotes.value }).from(commentVotes)
    .where(and(eq(commentVotes.userId, userId), inArray(commentVotes.commentId, ids)))
  for (const row of rows) out.set(row.id, row.value)
  return out
}

export interface NewComment {
  recipeId: string
  userId: string
  parentId: string | null
  text: string
}

/** Новый комментарий и всё, что пишется вместе с ним (extra — в той же транзакции, после комментария: ссылки
 *  уведомлений на него требуют, чтобы он уже был). */
export async function insertComment<T>(
  db: Db, data: NewComment, extra: (tx: Executor, comment: CommentRow) => Promise<T>,
): Promise<{ comment: CommentRow; extra: T }> {
  return db.transaction(async (tx) => {
    const [comment] = await tx.insert(comments).values(data).returning()
    if (!comment) throw new Error('комментарий не записан')
    return { comment, extra: await extra(tx, comment) }
  })
}

export async function updateText(db: Db, id: string, text: string) {
  const [row] = await db.update(comments).set({ text, editedAt: new Date() }).where(eq(comments.id, id)).returning()
  return row ?? null
}

/** Удалить: с ответами — остаётся пустым («комментарий удалён», forget убирает его уведомления), без ответов —
 *  совсем; пустой удалённый родитель без других ответов уходит вместе с последним ответом. */
export async function removeComment(db: Db, comment: CommentRow, forget: (tx: Executor) => Promise<void>) {
  await db.transaction(async (tx) => {
    const [replies] = await tx.select({ n: count() }).from(comments).where(eq(comments.parentId, comment.id))
    if (replies?.n) {
      await tx.update(comments).set({ text: '', deletedAt: new Date() }).where(eq(comments.id, comment.id))
      await forget(tx)
      return
    }
    await tx.delete(comments).where(eq(comments.id, comment.id))
    if (!comment.parentId) return
    const [parent] = await tx.select().from(comments).where(eq(comments.id, comment.parentId))
    if (!parent?.deletedAt) return
    const [others] = await tx.select({ n: count() }).from(comments)
      .where(and(eq(comments.parentId, parent.id), ne(comments.id, comment.id)))
    if (!others?.n) await tx.delete(comments).where(eq(comments.id, parent.id))
  })
}

/** Голос за комментарий: 0 — снять. Возвращает новые счётчики. */
export async function saveVote(db: Db, userId: string, commentId: string, value: number): Promise<Tally> {
  return db.transaction(async (tx) => {
    if (value === 0) {
      await tx.delete(commentVotes).where(and(eq(commentVotes.userId, userId), eq(commentVotes.commentId, commentId)))
    } else {
      await tx.insert(commentVotes).values({ userId, commentId, value })
        .onConflictDoUpdate({ target: [commentVotes.userId, commentVotes.commentId], set: { value } })
    }
    return (await tallyOf(tx, [commentId])).get(commentId) ?? { likes: 0, dislikes: 0 }
  })
}
