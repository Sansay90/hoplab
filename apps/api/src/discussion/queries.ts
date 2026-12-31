// SQL раздела: комментарии к рецептам и голоса за них. Прав и HTTP здесь нет. Что должно записаться вместе с
// комментарием (уведомления — раздел notifications), приходит функцией и работает в той же транзакции.
import { and, asc, count, eq, inArray, ne, sql } from 'drizzle-orm'
import { commentVotes, comments, recipes, userAvatars, users } from '../db/schema'
import type { Db, DbOrTx, Tx } from '../db/client'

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

// ── запись под блокировкой строки рецепта ─────────────────────────────────────
// Порядок блокировок общий с разделом рецептов (recipes/queries.ts, underLock): сначала строка рецепта, потом
// комментарии. Добавление ответа, удаление и голоса берут её `for update`, правка — `for share`: удаление корня не
// стирает каскадом только что сохранённый ответ, два удаления последних ответов идут по очереди, голос и правка не
// попадают в исчезнувший комментарий. Права решает сервис: allow бросает ошибку — транзакция откатывается.

/** Что права знают о рецепте, прочитанном под блокировкой. */
export interface LockedRecipe {
  id: string
  userId: string
  visibility: string
}

async function lockRecipe(tx: Tx, id: string, mode: 'share' | 'update'): Promise<LockedRecipe | null> {
  const [recipe] = await tx.select({ id: recipes.id, userId: recipes.userId, visibility: recipes.visibility }).from(recipes)
    .where(eq(recipes.id, id)).for(mode)
  return recipe ?? null
}

/** Комментарий под блокировкой его рецепта (свежая строка); null — комментария или рецепта уже нет. */
async function underComment<T>(
  db: DbOrTx, commentId: string, mode: 'share' | 'update', allow: (comment: CommentRow, recipe: LockedRecipe) => void,
  write: (tx: Tx, comment: CommentRow, recipe: LockedRecipe) => Promise<T>,
): Promise<T | null> {
  const [known] = await db.select({ recipeId: comments.recipeId }).from(comments).where(eq(comments.id, commentId))
  if (!known) return null
  return db.transaction(async (tx) => {
    const recipe = await lockRecipe(tx, known.recipeId, mode)
    if (!recipe) return null
    const [comment] = await tx.select().from(comments).where(eq(comments.id, commentId))
    if (!comment) return null
    allow(comment, recipe)
    return write(tx, comment, recipe)
  })
}

export interface NewComment {
  recipeId: string
  userId: string
  /** Комментарий, на который отвечают (ответ на ответ встанет в ту же ветку). */
  repliedToId: string | null
  text: string
}

/** Что известно под блокировкой, пока пишется комментарий: свежий рецепт и тот, кому отвечают. */
export interface InsertContext {
  recipe: LockedRecipe
  repliedTo: CommentRow | null
}

/** Новый комментарий и всё, что пишется вместе с ним (extra — в той же транзакции, после комментария: ссылки
 *  уведомлений на него требуют, чтобы он уже был). 'no_recipe' — рецепта уже нет; 'no_reply_target' — комментария,
 *  на который отвечали, уже нет; 'other_recipe' — он из другого рецепта. */
export async function insertComment<T>(
  db: Db, data: NewComment, allow: (recipe: LockedRecipe) => void, extra: (tx: Tx, comment: CommentRow, context: InsertContext) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    const recipe = await lockRecipe(tx, data.recipeId, 'update')
    if (!recipe) return 'no_recipe' as const
    allow(recipe)
    let repliedTo: CommentRow | null = null
    if (data.repliedToId) {
      const [found] = await tx.select().from(comments).where(eq(comments.id, data.repliedToId))
      if (!found) return 'no_reply_target' as const
      if (found.recipeId !== data.recipeId) return 'other_recipe' as const
      repliedTo = found
    }
    const [comment] = await tx.insert(comments).values({
      recipeId: data.recipeId, userId: data.userId, text: data.text, parentId: repliedTo ? repliedTo.parentId ?? repliedTo.id : null,
    }).returning()
    if (!comment) throw new Error('комментарий не записан')
    return { comment: comment, extra: await extra(tx, comment, { recipe, repliedTo }) }
  })
}

/** Новый текст; null — комментария уже нет. */
export async function updateText(db: DbOrTx, id: string, text: string, allow: (comment: CommentRow, recipe: LockedRecipe) => void) {
  return underComment(db, id, 'share', allow, async (tx) => {
    const [row] = await tx.update(comments).set({ text, editedAt: new Date() }).where(eq(comments.id, id)).returning()
    return row ?? null
  })
}

/** Удалить: с ответами — остаётся пустым («комментарий удалён», forget убирает его уведомления), без ответов —
 *  совсем; пустой удалённый родитель без других ответов уходит вместе с последним ответом. Ветка перечитывается под
 *  блокировкой. null — комментария уже нет. */
export async function removeComment(
  db: DbOrTx, id: string, allow: (comment: CommentRow, recipe: LockedRecipe) => void, forget: (tx: Tx, comment: CommentRow) => Promise<void>,
) {
  return underComment(db, id, 'update', allow, async (tx, comment) => {
    const [replies] = await tx.select({ n: count() }).from(comments).where(eq(comments.parentId, comment.id))
    if (replies?.n) {
      await tx.update(comments).set({ text: '', deletedAt: new Date() }).where(eq(comments.id, comment.id))
      await forget(tx, comment)
      return true
    }
    await tx.delete(comments).where(eq(comments.id, comment.id))
    if (!comment.parentId) return true
    const [parent] = await tx.select().from(comments).where(eq(comments.id, comment.parentId))
    if (!parent?.deletedAt) return true
    const [others] = await tx.select({ n: count() }).from(comments)
      .where(and(eq(comments.parentId, parent.id), ne(comments.id, comment.id)))
    if (!others?.n) await tx.delete(comments).where(eq(comments.id, parent.id))
    return true
  })
}

/** Голос за комментарий: 0 — снять. Возвращает новые счётчики; null — комментария уже нет. Запись и подсчёт — под
 *  блокировкой рецепта: голоса идут по очереди. */
export async function saveVote(
  db: DbOrTx, userId: string, commentId: string, value: number, allow: (comment: CommentRow, recipe: LockedRecipe) => void,
): Promise<Tally | null> {
  return underComment(db, commentId, 'update', allow, async (tx) => {
    if (value === 0) {
      await tx.delete(commentVotes).where(and(eq(commentVotes.userId, userId), eq(commentVotes.commentId, commentId)))
    } else {
      await tx.insert(commentVotes).values({ userId, commentId, value })
        .onConflictDoUpdate({ target: [commentVotes.userId, commentVotes.commentId], set: { value } })
    }
    return (await tallyOf(tx, [commentId])).get(commentId) ?? { likes: 0, dislikes: 0 }
  })
}
