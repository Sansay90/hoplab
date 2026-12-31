// Смысл раздела: кто что видит и может с рецептом, его фото, избранным и голосами (service/app/recipes/store.py,
// discussion.py — голоса). Права — только через access.ts. NotFound — рецепта не видно (чужого личного не выдаём даже
// существованием), Forbidden — видно, но этого нельзя.
import { checkRecipe, programOf, recipeSchema, targetsOf, withoutWatts } from '@hoplab/core'
import type { Limits, Recipe } from '@hoplab/core'
import { PRIVATE, PUBLIC, canEdit, canModerate, canPublish, canView } from '../access'
import { avatarUrl, nickKey } from '../auth'
import type { Viewer } from '../auth'
import { currentDevice, limitsOf } from '../brewery'
import type { DbOrTx } from '../db'
import type { Deps } from '../deps'
import { Conflict, Forbidden, Invalid, NotFound, Unauthorized } from '../errors'
import { parseId } from '../ids'
import { PHOTOS_PER_RECIPE, preparePhoto } from '../photos'
import * as q from './queries'
import type { Photo, RecipeMeta, RecipeSummary, Visibility, Votes } from './schemas'

/** Чтение — из пула или из транзакции вызывающего раздела. */
type Context = { db: DbOrTx }

const unix = (date: Date) => date.getTime() / 1000
const unixOrNull = (date: Date | null) => date ? unix(date) : null

const author = (a: q.AuthorRow) => ({ id: a.id, name: a.name, avatar: avatarUrl(a.id, a.avatarVersion, a.hasAvatar) })

/** Рецепт, как его видят другие разделы: строка и документ по схеме (недостающее — по умолчанию, без мощности ТЭНа). */
export interface RecipeRecord {
  id: string
  userId: string
  name: string
  visibility: Visibility
  doc: Recipe
}

/** Документ из базы: по схеме (поля, которых не было в старом документе, — по умолчанию) и без мощности ТЭНа. */
const docOf = (row: q.RecipeRow) => withoutWatts(recipeSchema.parse(row.doc))

/** Рецепт, который видит viewer, вместе с автором; NotFound — нет такого или не видно. */
async function visible(deps: Context, viewer: Viewer | null, rid: string) {
  const id = parseId(rid)
  const found = id ? await q.recipeWithAuthor(deps.db, id) : null
  if (!found || !canView(viewer, found.recipe)) throw new NotFound('рецепт не найден')
  return found
}

/** Первый абзац описания одной строкой: карточка всё равно обрежет до двух строк. */
export function excerpt(text: string | null | undefined, limit = 220) {
  const first = (text ?? '').trim().split(/\n\s*\n/)[0] ?? ''
  const line = first.split(/\s+/).filter(Boolean).join(' ')
  const chars = [...line]
  if (chars.length <= limit) return line
  const cut = chars.slice(0, limit).join('')
  const space = cut.lastIndexOf(' ')
  return `${space < 0 ? cut : cut.slice(0, space)}…`
}

// ── чтение ────────────────────────────────────────────────────────────────────

export interface ListOptions {
  mine: boolean
  favorites: boolean
  /** Ник: рецепты этого пивовара — его опубликованные, свои — все. */
  author?: string | undefined
}

/** Опубликованные рецепты всех и свои, недавно изменённые первыми. mine и favorites — только для вошедших (401). */
export async function listRecipes(deps: Context, viewer: Viewer | null, options: ListOptions): Promise<RecipeSummary[]> {
  if ((options.mine || options.favorites) && viewer === null) throw new Unauthorized('войдите')
  let authorId: string | null = null
  if (options.author !== undefined) {
    authorId = await q.userIdByNickKey(deps.db, nickKey(options.author.trim()))
    if (authorId === null) return []
  }
  const rows = await q.listRecipes(deps.db, { viewerId: viewer?.id ?? null, ...options, authorId })
  const ids = rows.map(row => row.recipe.id)
  // варки и избранное — свои, чужие никому не видны
  const [brewed, starred, photos, tally, comments, total] = await Promise.all([
    viewer ? q.brewedBy(deps.db, viewer.id, ids) : new Map<string, { count: number; last: Date | null }>(),
    viewer ? q.starredAmong(deps.db, viewer.id, ids) : new Set<string>(),
    q.photoIdsOf(deps.db, ids), q.tallyOf(deps.db, ids), q.commentCountsOf(deps.db, ids), q.brewsTotalOf(deps.db, ids),
  ])
  return rows.map(({ recipe, author: who }) => {
    // сводка — по документу как он хранится (с мощностью и нагревом), как у прежнего сервиса; в ответе мощности нет
    const stored = recipeSchema.parse(recipe.doc)
    const doc = withoutWatts(stored)
    const steps = programOf(stored)
    const mine = brewed.get(recipe.id)
    const votes = tally.get(recipe.id)
    return {
      id: recipe.id, name: recipe.name, style: doc.style, targets: doc.targets, volume: doc.batch.volume,
      steps: steps.length, minutes: steps.reduce((sum, step) => sum + step.minutes, 0),
      brews: mine?.count ?? 0, lastBrewedAt: mine?.last ? unix(mine.last) : null, updatedAt: unix(recipe.updatedAt),
      about: excerpt(doc.notes), photos: photos.get(recipe.id) ?? [], author: author(who),
      mine: recipe.userId === viewer?.id, visibility: recipe.visibility as Visibility,
      publishedAt: unixOrNull(recipe.publishedAt), favorite: starred.has(recipe.id),
      likes: votes?.likes ?? 0, dislikes: votes?.dislikes ?? 0, comments: comments.get(recipe.id) ?? 0,
      brewsTotal: total.get(recipe.id) ?? 0,
    }
  })
}

/** Рецепт и то, что о нём знать интерфейсу: автор, видимость, что можно тому, кто спрашивает. */
export async function recipeDetail(deps: Context, viewer: Viewer | null, rid: string) {
  const { recipe, author: who } = await visible(deps, viewer, rid)
  const ids = [recipe.id]
  const [starred, tally, myVotes, comments, total] = await Promise.all([
    viewer ? q.starredAmong(deps.db, viewer.id, ids) : new Set<string>(),
    q.tallyOf(deps.db, ids), viewer ? q.votesOf(deps.db, viewer.id, ids) : new Map<string, number>(),
    q.commentCountsOf(deps.db, ids), q.brewsTotalOf(deps.db, ids),
  ])
  const meta: RecipeMeta = {
    author: author(who), mine: recipe.userId === viewer?.id, visibility: recipe.visibility as Visibility,
    publishedAt: unixOrNull(recipe.publishedAt), favorite: starred.has(recipe.id),
    likes: tally.get(recipe.id)?.likes ?? 0, dislikes: tally.get(recipe.id)?.dislikes ?? 0,
    vote: myVotes.get(recipe.id) ?? 0, comments: comments.get(recipe.id) ?? 0, brewsTotal: total.get(recipe.id) ?? 0,
    canEdit: canEdit(viewer, recipe), canModerate: canModerate(viewer, recipe),
  }
  return { ...docOf(recipe), meta }
}

// ── для других разделов ───────────────────────────────────────────────────────

/** Рецепт, который виден viewer (опубликованный или свой). NotFound «рецепт не найден» — нет такого или не видно:
 *  обсуждение и уведомления берут отсюда автора и название. */
export async function getVisibleRecipe(deps: Context, viewer: Viewer | null, rid: string): Promise<RecipeRecord> {
  const { recipe } = await visible(deps, viewer, rid)
  return { id: recipe.id, userId: recipe.userId, name: recipe.name, visibility: recipe.visibility as Visibility, doc: docOf(recipe) }
}

/** Рецепт, запущенный на пивоварне пользователя userId (агент присылает id рецепта программы): виден ему — свой или
 *  опубликованный — тогда документ по схеме, иначе null (id чужого личного агент не подставит). db — и транзакция
 *  журнала пивоварни. */
export async function recipeForAgent(deps: { db: DbOrTx }, userId: string, rid: string) {
  const id = parseId(rid)
  const found = id ? await q.recipeForUser(deps.db, id, userId) : null
  if (!found || !canView(found.user, found.recipe)) return null
  const doc = recipeSchema.safeParse(found.recipe.doc)
  return doc.success ? { id: found.recipe.id, doc: withoutWatts(doc.data) } : null
}

/** Рецепт для «Сварить»: тот, что виден варщику; название партии — из документа. */
export async function recipeForBrew(deps: Context, viewer: Viewer, rid: string) {
  const { id, doc } = await getVisibleRecipe(deps, viewer, rid)
  return { id, name: doc.name || 'Варка', doc }
}

// ── запись ────────────────────────────────────────────────────────────────────
// Права проверяются по свежей строке рецепта под её блокировкой (queries.ts): между чтением и записью рецепт могли
// сделать личным или удалить. Решение — здесь, запрос зовёт его внутри транзакции. Нет рецепта — NotFound.

const NO_RECIPE = 'рецепт не найден'

/** Правило для записи: рецепт виден viewer (иначе NotFound), затем rule — Forbidden, если этого нельзя. */
const rule = (viewer: Viewer, check: (recipe: q.LockedRecipe) => void) => (recipe: q.LockedRecipe) => {
  if (!canView(viewer, recipe)) throw new NotFound(NO_RECIPE)
  check(recipe)
}

const mustEdit = (viewer: Viewer, message: string) => rule(viewer, (recipe) => {
  if (!canEdit(viewer, recipe)) throw new Forbidden(message)
})

/** Рецепт id из адреса; мусор — NotFound, как «такого нет». */
function recipeId(rid: string) {
  const id = parseId(rid)
  if (!id) throw new NotFound(NO_RECIPE)
  return id
}

/** Убрать null: в базе документ хранится без пустых полей — как сохранял прежний сервис; при чтении схема вернёт их. */
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null).map(([k, v]) => [k, dropNulls(v)]))
  }
  return value
}

/** Создать (rid = null) или сохранить рецепт → id. Название — без пробелов по краям, пустое — отказ (checkRecipe).
 *  Мощность ТЭНа у рецепта не хранится, показатели считает сервис — присланные не сохраняются. Программа проверяется до записи: пивоварня должна её принять (limits — её ограничения). */
export async function saveRecipe(
  deps: Context, viewer: Viewer, rid: string | null, input: Recipe, limits?: Limits,
): Promise<string> {
  const plain = withoutWatts({ ...input, name: input.name.trim() })
  const doc = { ...plain, targets: targetsOf(plain) }
  // ограничения пивоварни пользователя (сообщает агент; без пивоварни — по умолчанию), как Brewery.check у Python
  const problem = checkRecipe(doc, limits ?? await limitsOf(deps, await currentDevice(deps, viewer.id)))
  if (problem) throw new Invalid(problem)
  const stored = dropNulls(doc) as Record<string, unknown>
  if (rid === null) return q.insertRecipe(deps.db, viewer.id, doc.name, stored)
  const id = recipeId(rid)
  const saved = await q.updateRecipe(deps.db, id, doc.name, stored, mustEdit(viewer, 'это чужой рецепт — сохраните себе копию'))
  if (!saved) throw new NotFound(NO_RECIPE)
  return id
}

export async function deleteRecipe(deps: Context, viewer: Viewer, rid: string) {
  const deleted = await q.deleteRecipe(deps.db, recipeId(rid), rule(viewer, (recipe) => {
    if (!canEdit(viewer, recipe) && !canModerate(viewer, recipe)) throw new Forbidden('удалить можно только свой рецепт')
  }))
  if (!deleted) throw new NotFound(NO_RECIPE)
}

/** Опубликовать или снять с публикации. Автор — в обе стороны (публиковать — с подтверждённой почтой),
 *  администратор — только снять чужой рецепт с публикации. */
export async function setVisibility(deps: Context, viewer: Viewer, rid: string, visibility: Visibility) {
  const changed = await q.setVisibility(deps.db, recipeId(rid), visibility, rule(viewer, (recipe) => {
    if (canEdit(viewer, recipe)) {
      if (visibility === PUBLIC && !canPublish(viewer)) throw new Forbidden('подтвердите почту, чтобы публиковать рецепты')
    } else if (!(canModerate(viewer, recipe) && visibility === PRIVATE)) {
      throw new Forbidden('это чужой рецепт')
    }
  }))
  if (!changed) throw new NotFound(NO_RECIPE)
}

/** В избранное или из него — любой видимый рецепт, свой тоже. Повторное действие ничего не меняет. */
export async function setFavorite(deps: Context, viewer: Viewer, rid: string, on: boolean) {
  const done = await (on ? q.addFavorite : q.removeFavorite)(deps.db, viewer.id, recipeId(rid), rule(viewer, () => undefined))
  if (!done) throw new NotFound(NO_RECIPE)
}

const VOTES = [-1, 0, 1]

/** Голос за рецепт: 1 — нравится, −1 — не нравится, 0 — снять. За свой рецепт не голосуют. */
export async function voteRecipe(deps: Context, viewer: Viewer, rid: string, value: number): Promise<Votes> {
  if (!VOTES.includes(value)) throw new Invalid('голос — 1, −1 или 0')
  const tally = await q.saveVote(deps.db, viewer.id, recipeId(rid), value, rule(viewer, (recipe) => {
    if (recipe.userId === viewer.id) throw new Forbidden('за свой рецепт голосовать нельзя')
  }))
  if (!tally) throw new NotFound(NO_RECIPE)
  return { ...tally, vote: value }
}

// ── фото пива ─────────────────────────────────────────────────────────────────

const PHOTOS_FULL = `у рецепта уже ${PHOTOS_PER_RECIPE} фото`

const photoView = (p: { id: string; credit: string | null; createdAt: Date }): Photo => ({ id: p.id, credit: p.credit, createdAt: unix(p.createdAt) })

export async function listPhotos(deps: Context, viewer: Viewer | null, rid: string) {
  const { recipe } = await visible(deps, viewer, rid)
  return (await q.photosOfRecipe(deps.db, recipe.id)).map(photoView)
}

/** Добавить фото к своему рецепту. Unsupported — не JPEG, PNG или WebP или слишком большая; Conflict — у рецепта уже
 *  12 фото. Права и лимит проверяются до разбора картинки (разбор дорогой по памяти и времени и идёт по одному, через
 *  deps.images), а при записи — ещё раз, под блокировкой рецепта. */
export async function addPhoto(deps: Pick<Deps, 'db' | 'images'>, viewer: Viewer, rid: string, data: Buffer, credit: string | undefined) {
  const id = recipeId(rid)
  const allow = mustEdit(viewer, 'добавить фото можно только к своему рецепту')
  const known = await q.recipeAccess(deps.db, id)
  if (!known) throw new NotFound(NO_RECIPE)
  allow(known)
  if (await q.photoCount(deps.db, id) >= PHOTOS_PER_RECIPE) throw new Conflict(PHOTOS_FULL)
  const { kind, thumb } = await deps.images.run(() => preparePhoto(data))
  const saved = await q.insertPhoto(deps.db, { recipeId: id, userId: viewer.id, contentType: kind, data, thumb, credit }, PHOTOS_PER_RECIPE, allow)
  if (saved === null) throw new NotFound(NO_RECIPE)
  if (saved === 'limit') throw new Conflict(PHOTOS_FULL)
  return photoView(saved)
}

/** Сама картинка: превью (JPEG), если просили и оно есть, иначе снимок как загружен. Права — до чтения байтов, из базы
 *  берётся только нужное представление. */
export async function photoImage(deps: Context, viewer: Viewer | null, pid: string, thumb: boolean) {
  const id = parseId(pid)
  const found = id ? await q.photoWithOwner(deps.db, id) : null
  if (!found || !canView(viewer, found.recipe)) throw new NotFound('фото не найдено')
  const asThumb = thumb && found.hasThumb
  const data = await q.photoBytes(deps.db, found.id, asThumb)
  if (!data) throw new NotFound('фото не найдено')
  return { type: asThumb ? 'image/jpeg' : found.contentType, data }
}

export async function deletePhoto(deps: Context, viewer: Viewer, pid: string) {
  const id = parseId(pid)
  const gone = new NotFound('фото не найдено')
  if (!id) throw gone
  const deleted = await q.deletePhoto(deps.db, id, (recipe) => {
    if (!canView(viewer, recipe)) throw gone
    if (!canEdit(viewer, recipe) && !canModerate(viewer, recipe)) throw new Forbidden('удалить можно только фото своего рецепта')
  })
  if (!deleted) throw gone
}
