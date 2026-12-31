// SQL раздела: рецепты, фото, избранное, голоса. Прав и HTTP здесь нет. Рецепт — документ JSONB (doc); показатели
// списка (избранное, голоса, варки, комментарии) читаются отдельными запросами сразу по всем id страницы.
import { and, asc, count, desc, eq, exists, inArray, isNotNull, isNull, max, or, sql } from 'drizzle-orm'
import { brewEntries, brews, comments, favorites, recipePhotos, recipeVotes, recipes, userAvatars, users } from '../db/schema'
import type { DbOrTx, Tx } from '../db/client'

export type RecipeRow = typeof recipes.$inferSelect

/** Автор рецепта: ник и аватар (байты — в user_avatars, версия — в users); почты здесь нет. */
export interface AuthorRow {
  id: string
  name: string | null
  avatarVersion: number
  hasAvatar: boolean
}

export interface RecipeWithAuthor {
  recipe: RecipeRow
  author: AuthorRow
}

/** Версия формата документа рецепта (recipes.doc_version). */
const DOC_VERSION = 1

const authorColumns = {
  id: users.id,
  name: users.name,
  avatarVersion: users.avatarVersion,
  hasAvatar: sql<boolean>`exists (select 1 from ${userAvatars} where ${userAvatars.userId} = ${users.id})`.as('has_avatar'),
}

// ── рецепты ───────────────────────────────────────────────────────────────────

/** Id зарегистрированного пользователя по ключу ника или null. */
export async function userIdByNickKey(db: DbOrTx, nickKey: string) {
  const [row] = await db.select({ id: users.id }).from(users).where(and(eq(users.nameKey, nickKey), isNotNull(users.email)))
  return row?.id ?? null
}

export interface ListFilter {
  viewerId: string | null
  /** Только свои. */
  mine: boolean
  /** Только избранные (из тех, что видно). */
  favorites: boolean
  /** Только рецепты этого пользователя. */
  authorId: string | null
}

/** Рецепты, которые видно viewerId (опубликованные и свои), недавно изменённые первыми. */
export async function listRecipes(db: DbOrTx, f: ListFilter): Promise<RecipeWithAuthor[]> {
  const visible = f.viewerId === null
    ? eq(recipes.visibility, 'public')
    : or(eq(recipes.visibility, 'public'), eq(recipes.userId, f.viewerId))
  const starred = f.favorites && f.viewerId !== null
    ? exists(db.select({ one: sql`1` }).from(favorites).where(and(eq(favorites.recipeId, recipes.id), eq(favorites.userId, f.viewerId))))
    : undefined
  const rows = await db.select({ recipe: recipes, author: authorColumns }).from(recipes)
    .innerJoin(users, eq(users.id, recipes.userId))
    .where(and(
      f.mine && f.viewerId !== null ? eq(recipes.userId, f.viewerId) : visible,
      starred,
      f.authorId === null ? undefined : eq(recipes.userId, f.authorId),
    ))
    .orderBy(desc(recipes.updatedAt), desc(recipes.id))
  return rows
}

export async function recipeWithAuthor(db: DbOrTx, id: string): Promise<RecipeWithAuthor | null> {
  const [row] = await db.select({ recipe: recipes, author: authorColumns }).from(recipes)
    .innerJoin(users, eq(users.id, recipes.userId)).where(eq(recipes.id, id))
  return row ?? null
}

/** Новый рецепт (личный, пока автор его не опубликует) → id. */
/** Рецепт и тот, для кого он (id, роль, подтверждена ли почта) — права решает сервис; чего-то нет — null. */
export async function recipeForUser(db: DbOrTx, id: string, userId: string) {
  const [recipe] = await db.select().from(recipes).where(eq(recipes.id, id))
  const [user] = await db.select({ id: users.id, role: users.role, emailVerifiedAt: users.emailVerifiedAt }).from(users)
    .where(eq(users.id, userId))
  return recipe && user ? { recipe, user } : null
}

export async function insertRecipe(db: DbOrTx, userId: string, name: string, doc: Record<string, unknown>) {
  const [row] = await db.insert(recipes).values({ userId, name, doc, docVersion: DOC_VERSION }).returning({ id: recipes.id })
  if (!row) throw new Error('рецепт не записан')
  return row.id
}

// ── запись под блокировкой строки рецепта ─────────────────────────────────────

/** Что о рецепте знают права: чей и кому виден — по свежей строке, прочитанной под блокировкой. */
export interface LockedRecipe {
  id: string
  userId: string
  visibility: string
}

/**
 * Изменить что-то, что зависит от рецепта, под блокировкой его строки: права проверяются по свежей строке, а не по
 * прочитанной раньше (рецепт успели сделать личным или удалить). allow решает сервис: бросает ошибку — транзакция
 * откатывается. null — рецепта уже нет. `share` — права не должны измениться, пока пишем (избранное); `update` —
 * записи по рецепту идут по очереди (изменение, удаление, голоса, фото).
 */
async function underLock<T>(
  db: DbOrTx, id: string, mode: 'share' | 'update', allow: (recipe: LockedRecipe) => void,
  write: (tx: Tx, recipe: LockedRecipe) => Promise<T>,
): Promise<T | null> {
  return db.transaction(async (tx) => {
    const [recipe] = await tx.select({ id: recipes.id, userId: recipes.userId, visibility: recipes.visibility }).from(recipes)
      .where(eq(recipes.id, id)).for(mode)
    if (!recipe) return null
    allow(recipe)
    return write(tx, recipe)
  })
}

/** Чей рецепт и кому виден — без блокировки и без документа (предварительная проверка до дорогой работы). */
export async function recipeAccess(db: DbOrTx, id: string): Promise<LockedRecipe | null> {
  const [row] = await db.select({ id: recipes.id, userId: recipes.userId, visibility: recipes.visibility }).from(recipes).where(eq(recipes.id, id))
  return row ?? null
}

/** Сохранить рецепт; false — его уже нет. */
export async function updateRecipe(db: DbOrTx, id: string, name: string, doc: Record<string, unknown>, allow: (recipe: LockedRecipe) => void) {
  return underLock(db, id, 'update', allow, async (tx) => {
    await tx.update(recipes).set({ name, doc, docVersion: DOC_VERSION, updatedAt: new Date() }).where(eq(recipes.id, id))
    return true
  })
}

/** Фото, избранное и голоса уходят каскадом; у партий ссылка на рецепт обнуляется. null — рецепта уже нет. */
export async function deleteRecipe(db: DbOrTx, id: string, allow: (recipe: LockedRecipe) => void) {
  return underLock(db, id, 'update', allow, async (tx) => {
    await tx.delete(recipes).where(eq(recipes.id, id))
    return true
  })
}

/** publishedAt ставится, когда рецепт стал опубликованным из личного — по свежей строке, поэтому два одновременных
 *  запроса публикации не затрут его друг другу. null — рецепта уже нет. */
export async function setVisibility(db: DbOrTx, id: string, visibility: 'private' | 'public', allow: (recipe: LockedRecipe) => void) {
  return underLock(db, id, 'update', allow, async (tx, recipe) => {
    const publishedAt = visibility === 'public' && recipe.visibility !== 'public' ? new Date() : undefined
    await tx.update(recipes).set({ visibility, ...(publishedAt ? { publishedAt } : {}) }).where(eq(recipes.id, id))
    return true
  })
}

// ── то, что знает о рецептах тот, кто спрашивает, и все вместе ────────────────

/** {id рецепта: сколько раз и когда последний раз варил его этот пользователь}. */
export async function brewedBy(db: DbOrTx, userId: string, ids: string[]) {
  const out = new Map<string, { count: number; last: Date | null }>()
  if (!ids.length) return out
  const rows = await db.select({ id: brews.recipeId, n: count(), last: max(brews.startedAt) }).from(brews)
    .where(and(eq(brews.userId, userId), inArray(brews.recipeId, ids))).groupBy(brews.recipeId)
  for (const row of rows) if (row.id) out.set(row.id, { count: row.n, last: row.last })
  return out
}

/** Какие из ids лежат у пользователя в избранном. */
export async function starredAmong(db: DbOrTx, userId: string, ids: string[]) {
  if (!ids.length) return new Set<string>()
  const rows = await db.select({ id: favorites.recipeId }).from(favorites)
    .where(and(eq(favorites.userId, userId), inArray(favorites.recipeId, ids)))
  return new Set(rows.map(row => row.id))
}

/** {id рецепта: id фото}, старые первыми. */
export async function photoIdsOf(db: DbOrTx, ids: string[]) {
  const out = new Map<string, string[]>()
  if (!ids.length) return out
  const rows = await db.select({ recipeId: recipePhotos.recipeId, id: recipePhotos.id }).from(recipePhotos)
    .where(inArray(recipePhotos.recipeId, ids)).orderBy(asc(recipePhotos.createdAt), asc(recipePhotos.id))
  for (const row of rows) out.set(row.recipeId, [...(out.get(row.recipeId) ?? []), row.id])
  return out
}

export interface Tally {
  likes: number
  dislikes: number
}

/** {id рецепта: голоса «нравится» и «не нравится»}. */
export async function tallyOf(db: DbOrTx, ids: string[]) {
  const out = new Map<string, Tally>()
  if (!ids.length) return out
  const rows = await db.select({
    id: recipeVotes.recipeId,
    likes: sql<number>`count(*) filter (where ${recipeVotes.value} > 0)`.mapWith(Number),
    dislikes: sql<number>`count(*) filter (where ${recipeVotes.value} < 0)`.mapWith(Number),
  }).from(recipeVotes).where(inArray(recipeVotes.recipeId, ids)).groupBy(recipeVotes.recipeId)
  for (const row of rows) out.set(row.id, { likes: row.likes, dislikes: row.dislikes })
  return out
}

/** {id рецепта: голос этого пользователя}. */
export async function votesOf(db: DbOrTx, userId: string, ids: string[]) {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const rows = await db.select({ id: recipeVotes.recipeId, value: recipeVotes.value }).from(recipeVotes)
    .where(and(eq(recipeVotes.userId, userId), inArray(recipeVotes.recipeId, ids)))
  for (const row of rows) out.set(row.id, row.value)
  return out
}

/** {id рецепта: комментариев} — без удалённых. */
export async function commentCountsOf(db: DbOrTx, ids: string[]) {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const rows = await db.select({ id: comments.recipeId, n: count() }).from(comments)
    .where(and(inArray(comments.recipeId, ids), isNull(comments.deletedAt))).groupBy(comments.recipeId)
  for (const row of rows) out.set(row.id, row.n)
  return out
}

/** {id рецепта: сколько раз его сварили все пивовары}: сваренная — разлитая и не вылитая партия; от одного пивовара —
 *  не больше одной в день; кто варил, не раскрывается. */
export async function brewsTotalOf(db: DbOrTx, ids: string[]) {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const entry = (kind: string, brewId: typeof brews.id) =>
    db.select({ one: sql`1` }).from(brewEntries).where(and(eq(brewEntries.brewId, brewId), eq(brewEntries.kind, kind)))
  const days = db.selectDistinct({
    recipeId: brews.recipeId,
    userId: brews.userId,
    day: sql`date_trunc('day', ${brews.startedAt})`.as('day'),
  }).from(brews).where(and(
    inArray(brews.recipeId, ids),
    exists(entry('package', brews.id)),
    sql`not ${exists(entry('dumped', brews.id))}`,
  )).as('days')
  const rows = await db.select({ id: days.recipeId, n: count() }).from(days).groupBy(days.recipeId)
  for (const row of rows) if (row.id) out.set(row.id, row.n)
  return out
}

// ── избранное и голоса ────────────────────────────────────────────────────────

export async function addFavorite(db: DbOrTx, userId: string, recipeId: string, allow: (recipe: LockedRecipe) => void) {
  return underLock(db, recipeId, 'share', allow, async (tx) => {
    await tx.insert(favorites).values({ userId, recipeId }).onConflictDoNothing()
    return true
  })
}

export async function removeFavorite(db: DbOrTx, userId: string, recipeId: string, allow: (recipe: LockedRecipe) => void) {
  return underLock(db, recipeId, 'share', allow, async (tx) => {
    await tx.delete(favorites).where(and(eq(favorites.userId, userId), eq(favorites.recipeId, recipeId)))
    return true
  })
}

/** Поставить, сменить (1 / −1) или снять (0) голос → голоса рецепта. Запись и подсчёт — под блокировкой рецепта: голоса
 *  идут по очереди, и каждый ответ считает уже все предыдущие. null — рецепта уже нет. */
export async function saveVote(db: DbOrTx, userId: string, recipeId: string, value: number, allow: (recipe: LockedRecipe) => void): Promise<Tally | null> {
  return underLock(db, recipeId, 'update', allow, async (tx) => {
    if (value === 0) {
      await tx.delete(recipeVotes).where(and(eq(recipeVotes.userId, userId), eq(recipeVotes.recipeId, recipeId)))
    } else {
      await tx.insert(recipeVotes).values({ userId, recipeId, value })
        .onConflictDoUpdate({ target: [recipeVotes.userId, recipeVotes.recipeId], set: { value } })
    }
    return (await tallyOf(tx, [recipeId])).get(recipeId) ?? { likes: 0, dislikes: 0 }
  })
}

// ── фото ──────────────────────────────────────────────────────────────────────

export async function photosOfRecipe(db: DbOrTx, recipeId: string) {
  return db.select({ id: recipePhotos.id, credit: recipePhotos.credit, createdAt: recipePhotos.createdAt }).from(recipePhotos)
    .where(eq(recipePhotos.recipeId, recipeId)).orderBy(asc(recipePhotos.createdAt), asc(recipePhotos.id))
}

export interface NewPhoto {
  recipeId: string
  userId: string
  contentType: string
  data: Buffer
  thumb: Buffer
  credit: string | undefined
}

/** Добавить фото; у рецепта уже limit фото — 'limit'. Проверка и запись под блокировкой рецепта: две загрузки разом
 *  не обойдут предел. */
export async function insertPhoto(db: DbOrTx, photo: NewPhoto, limit: number, allow: (recipe: LockedRecipe) => void) {
  return underLock(db, photo.recipeId, 'update', allow, async (tx) => {
    const [have] = await tx.select({ n: count() }).from(recipePhotos).where(eq(recipePhotos.recipeId, photo.recipeId))
    if ((have?.n ?? 0) >= limit) return 'limit' as const
    const [row] = await tx.insert(recipePhotos).values({ ...photo, credit: photo.credit ?? null })
      .returning({ id: recipePhotos.id, credit: recipePhotos.credit, createdAt: recipePhotos.createdAt })
    if (!row) throw new Error('фото не записано')
    return row
  })
}

/** Сколько фото у рецепта. */
export async function photoCount(db: DbOrTx, recipeId: string) {
  const [row] = await db.select({ n: count() }).from(recipePhotos).where(eq(recipePhotos.recipeId, recipeId))
  return row?.n ?? 0
}

/** Фото вместе с тем, что нужно для прав: чьё и кому виден рецепт. Самой картинки здесь нет — её читает photoBytes
 *  уже после проверки прав. */
export async function photoWithOwner(db: DbOrTx, id: string) {
  const [row] = await db.select({
    id: recipePhotos.id,
    recipeId: recipePhotos.recipeId,
    contentType: recipePhotos.contentType,
    hasThumb: sql<boolean>`${recipePhotos.thumb} is not null`,
    recipe: { userId: recipes.userId, visibility: recipes.visibility },
  }).from(recipePhotos).innerJoin(recipes, eq(recipes.id, recipePhotos.recipeId)).where(eq(recipePhotos.id, id))
  return row ?? null
}

/** Байты одного представления: превью или снимок как загружен; из базы приходит только оно. null — фото уже нет. */
export async function photoBytes(db: DbOrTx, id: string, thumb: boolean): Promise<Buffer | null> {
  if (thumb) {
    const [row] = await db.select({ bytes: recipePhotos.thumb }).from(recipePhotos).where(eq(recipePhotos.id, id))
    return row?.bytes ?? null
  }
  const [row] = await db.select({ bytes: recipePhotos.data }).from(recipePhotos).where(eq(recipePhotos.id, id))
  return row?.bytes ?? null
}

/** Удалить фото под блокировкой его рецепта; null — фото или рецепта уже нет. */
export async function deletePhoto(db: DbOrTx, id: string, allow: (recipe: LockedRecipe) => void) {
  const [photo] = await db.select({ recipeId: recipePhotos.recipeId }).from(recipePhotos).where(eq(recipePhotos.id, id))
  if (!photo) return null
  return underLock(db, photo.recipeId, 'update', allow, async (tx) => {
    const removed = await tx.delete(recipePhotos).where(eq(recipePhotos.id, id)).returning({ id: recipePhotos.id })
    return removed.length ? true : null
  })
}
