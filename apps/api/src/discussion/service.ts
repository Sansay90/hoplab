// Смысл раздела: обсуждение рецепта — комментарии с ответами (в одну ветку), правка, удаление, голоса за комментарии
// (service/app/recipes/discussion.py). Видно тем, кому виден рецепт (access.ts); писать и голосовать — вошедшим;
// править комментарий — его автору, удалять — ему и администратору. Голос — 1 (нравится) или −1 (не нравится), 0 —
// снять; за свой комментарий не голосуют. О новом комментарии сообщают автору рецепта и тому, кому ответили.
// NotFound — рецепта или комментария не видно.
import { canDeleteComment, canEditComment, canView, canVoteComment } from '../access'
import { avatarUrl } from '../auth'
import type { Viewer } from '../auth'
import type { Deps } from '../deps'
import { Forbidden, Invalid, NotFound, TooMany } from '../errors'
import { parseId } from '../ids'
import { announceNotices, commentPath, createNotices, excerpt, forgetNotices } from '../notifications'
import type { NewNotice } from '../notifications'
import { getVisibleRecipe } from '../recipes'
import * as q from './queries'
import type { Comment, Votes } from './schemas'

type Context = Pick<Deps, 'db'>

const TEXT_MAX = 2000
const VOTES = [-1, 0, 1]
const PUSH_TEXT = 100

const unix = (date: Date) => date.getTime() / 1000

const authorView = (a: q.AuthorRow) => ({ id: a.id, name: a.name, avatar: avatarUrl(a.id, a.avatarVersion, a.hasAvatar) })

function checkText(text: string) {
  const plain = text.trim()
  if (!plain) throw new Invalid('напишите текст комментария')
  if ([...plain].length > TEXT_MAX) throw new Invalid(`комментарий длиннее ${TEXT_MAX} знаков — сократите`)
  return plain
}

function checkVote(value: number) {
  if (!VOTES.includes(value)) throw new Invalid('голос — 1, −1 или 0')
  return value
}

/** Комментарий глазами viewer: удалённый — пустой и без автора; canEdit / canDelete — что можно тому, кто спрашивает. */
function view(viewer: Viewer | null, c: q.CommentRow, who: q.AuthorRow, tally: q.Tally | undefined, mine: number | undefined): Comment {
  const deleted = c.deletedAt !== null
  return {
    id: c.id, parentId: c.parentId, author: deleted ? null : authorView(who), text: deleted ? '' : c.text,
    createdAt: unix(c.createdAt), edited: c.editedAt !== null, deleted,
    likes: tally?.likes ?? 0, dislikes: tally?.dislikes ?? 0, vote: mine ?? 0,
    canEdit: canEditComment(viewer, c), canDelete: !deleted && canDeleteComment(viewer, c),
  }
}

/** Комментарий, который видит viewer (виден рецепт), и его автор; NotFound — нет такого или не видно. */
async function visibleComment(deps: Context, viewer: Viewer | null, cid: string) {
  const id = parseId(cid)
  const found = id ? await q.commentWithRecipe(deps.db, id) : null
  if (!found || !canView(viewer, found.recipe)) throw new NotFound('комментарий не найден')
  return found.comment
}

// ── комментарии ───────────────────────────────────────────────────────────────

/** Все комментарии рецепта, старые первыми; ответы — с parentId. Читать может и гость. */
export async function listComments(deps: Context, viewer: Viewer | null, rid: string): Promise<Comment[]> {
  const recipe = await getVisibleRecipe(deps, viewer, rid)
  const rows = await q.commentsOfRecipe(deps.db, recipe.id)
  const ids = rows.map(row => row.comment.id)
  const [tally, mine] = await Promise.all([q.tallyOf(deps.db, ids), viewer ? q.votesOf(deps.db, viewer.id, ids) : new Map<string, number>()])
  return rows.map(({ comment, author }) => view(viewer, comment, author, tally.get(comment.id), mine.get(comment.id)))
}

export interface CommentInput {
  text: string
  parentId?: string | null | undefined
}

const tooOften = (waitS: number) => new TooMany(`слишком часто — попробуйте через ${Math.max(1, Math.round(waitS / 60))} мин`)

/** Написать комментарий или ответ. Не чаще 5 в минуту и 60 в час (лимит считается только по удавшимся). Ответ на ответ
 *  встаёт в ту же ветку: уровень один. Уведомления — в той же транзакции; вкладки и push — после неё. */
export async function addComment(
  deps: Pick<Deps, 'db' | 'limits' | 'events' | 'pusher'>, viewer: Viewer, rid: string, input: CommentInput,
): Promise<Comment> {
  const key = `user:${viewer.id}`
  const wait = Math.max(deps.limits.commentsBurst.wait(key), deps.limits.commentsByUser.wait(key))
  if (wait) throw tooOften(wait)
  const text = checkText(input.text)
  const recipe = await getVisibleRecipe(deps, viewer, rid)
  let parent: q.CommentRow | null = null
  let repliedTo: q.CommentRow | null = null
  if (input.parentId) {
    repliedTo = parent = await visibleComment(deps, viewer, input.parentId)
    if (parent.recipeId !== recipe.id) throw new Invalid('ответ — только на комментарий этого рецепта')
    if (parent.parentId !== null) parent = await q.commentById(deps.db, parent.parentId) ?? parent // ответ на ответ — в ветку
  }

  const { comment, extra: created } = await q.insertComment(
    deps.db, { recipeId: recipe.id, userId: viewer.id, parentId: parent?.id ?? null, text },
    (tx, c) => {
      const who = viewer.name || 'Неизвестный пивовар'
      const name = recipe.name || 'Без названия'
      const body = `${who}: ${excerpt(text, PUSH_TEXT)}`
      const to = new Map<string, 'comment' | 'reply'>()
      if (recipe.userId !== viewer.id) to.set(recipe.userId, 'comment')
      if (repliedTo && repliedTo.userId !== viewer.id && repliedTo.deletedAt === null) to.set(repliedTo.userId, 'reply')
      const items = [...to].map(([userId, kind]): NewNotice => {
        const title = kind === 'reply' ? `Вам ответили в рецепте «${name}»` : `Новый комментарий к рецепту «${name}»`
        return {
          userId, kind, actorId: viewer.id, recipeId: recipe.id, commentId: c.id, data: { title, text: body },
          push: { title, body, tag: `comment-${c.id}`, url: commentPath(recipe.id, c.id) },
        }
      })
      return createNotices(tx, items)
    },
  )
  announceNotices(deps, created)
  deps.limits.commentsBurst.add(key)
  deps.limits.commentsByUser.add(key)
  return view(viewer, comment, { id: viewer.id, name: viewer.name, avatarVersion: viewer.avatarVersion, hasAvatar: viewer.hasAvatar }, undefined, undefined)
}

/** Изменить свой неудалённый комментарий. */
export async function editComment(deps: Context, viewer: Viewer, cid: string, text: string): Promise<Comment> {
  const plain = checkText(text)
  const found = await visibleComment(deps, viewer, cid)
  if (!canEditComment(viewer, found)) throw new Forbidden('изменить можно только свой комментарий')
  const saved = await q.updateText(deps.db, found.id, plain)
  if (!saved) throw new NotFound('комментарий не найден')
  const [who, tally, mine] = await Promise.all([q.authorOf(deps.db, saved.userId), q.tallyOf(deps.db, [saved.id]), q.votesOf(deps.db, viewer.id, [saved.id])])
  if (!who) throw new NotFound('комментарий не найден')
  return view(viewer, saved, who, tally.get(saved.id), mine.get(saved.id))
}

/** Удалить: свой — автору, любой — администратору. С ответами остаётся пустым, без ответов — совсем. */
export async function deleteComment(deps: Context, viewer: Viewer, cid: string) {
  const found = await visibleComment(deps, viewer, cid)
  if (!canDeleteComment(viewer, found)) throw new Forbidden('удалить можно только свой комментарий')
  await q.removeComment(deps.db, found, tx => forgetNotices(tx, found.id))
}

// ── голоса ────────────────────────────────────────────────────────────────────

/** Голос за комментарий: 1 — нравится, −1 — не нравится, 0 — снять. Не за свой и не за удалённый. */
export async function voteComment(deps: Context, viewer: Viewer, cid: string, value: number): Promise<Votes> {
  checkVote(value)
  const found = await visibleComment(deps, viewer, cid)
  if (!canVoteComment(viewer, found)) throw new Forbidden('за свой комментарий голосовать нельзя')
  if (found.deletedAt !== null) throw new Invalid('комментарий удалён')
  return { ...await q.saveVote(deps.db, viewer.id, found.id, value), vote: value }
}
