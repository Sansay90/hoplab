// Смысл раздела: уведомления на сайте — кому и о чём сообщить, лента, непрочитанные, настройки push
// (service/app/notifications/feed.py). О новом комментарии узнают автор рецепта (comment) и автор комментария, на
// который ответили (reply); если это один человек — одно уведомление, «ответ». О своих комментариях не сообщаем.
// Уведомление пишется в той же транзакции, что и его причина (createNotices принимает db или транзакцию), а вкладкам
// и на устройства уходит после неё (announceNotices). Удалили комментарий — уходят и уведомления о нём.
import { avatarUrl } from '../auth'
import type { Viewer } from '../auth'
import type { DbOrTx } from '../db'
import type { Deps } from '../deps'
import { publishNotice } from '../events'
import { parseId } from '../ids'
import type { PushNote } from '../push'
import * as q from './queries'
import type { Kind } from './queries'
import type { Notification } from './schemas'

const LIST_MAX = 50
/** Сколько текста комментария показать в уведомлении. */
const EXCERPT = 140

const unix = (date: Date) => date.getTime() / 1000

/** Текст одной строкой, не длиннее limit знаков (последний — «…»). */
export function excerpt(text: string, limit = EXCERPT) {
  const line = text.split(/\s+/).filter(Boolean).join(' ')
  const chars = [...line]
  return chars.length <= limit ? line : `${chars.slice(0, limit - 1).join('').trimEnd()}…`
}

/** Адрес комментария на странице рецепта — туда ведёт уведомление. */
export const commentPath = (recipeId: string, commentId: string) => `/recipes/${recipeId}#c-${commentId}`

// ── запись (для других разделов) ──────────────────────────────────────────────

/** Новое уведомление. data — снимок для ленты напоминаний и push: заголовок и текст, как их видел человек. */
export interface NewNotice {
  userId: string
  kind: Kind
  actorId?: string | null
  recipeId?: string | null
  commentId?: string | null
  brewId?: string | null
  data: { title: string; text: string }
  /** Push на устройства (если человек его не выключил); null — только на сайте. */
  push: PushNote | null
}

/** Записанное уведомление и push, который из него выйдет (после проверки настроек человека). */
export interface CreatedNotice {
  id: string
  userId: string
  kind: Kind
  push: PushNote | null
}

/** Записать уведомления. db — пул или транзакция: вызывайте в той же транзакции, что и причина уведомления, а
 *  announceNotices — после её commit. */
export async function createNotices(db: DbOrTx, items: NewNotice[]): Promise<CreatedNotice[]> {
  if (!items.length) return []
  const rows = await q.insertNotices(db, items.map(item => ({
    userId: item.userId, kind: item.kind, actorId: item.actorId ?? null, recipeId: item.recipeId ?? null,
    commentId: item.commentId ?? null, brewId: item.brewId ?? null, data: item.data,
  })))
  const [comments, brews] = await Promise.all([
    q.usersWantingPush(db, [...new Set(items.filter(i => i.kind !== 'brew').map(i => i.userId))], 'comments'),
    q.usersWantingPush(db, [...new Set(items.filter(i => i.kind === 'brew').map(i => i.userId))], 'brews'),
  ])
  return rows.map((row, i) => {
    const wanted = (row.kind === 'brew' ? brews : comments).has(row.userId)
    return { id: row.id, userId: row.userId, kind: row.kind, push: wanted ? items[i]?.push ?? null : null }
  })
}

/** Сообщить о записанных уведомлениях: вкладкам — «новое уведомление», устройствам — push. Не ждёт и не бросает. */
export function announceNotices(deps: Pick<Deps, 'events' | 'pusher'>, created: CreatedNotice[]) {
  for (const userId of new Set(created.map(c => c.userId))) publishNotice(deps.events, userId)
  for (const c of created) if (c.push) deps.pusher.notify(c.userId, c.push)
}

/** Записать и сразу сообщить — когда уведомление не связано с транзакцией (иначе createNotices + announceNotices). */
export async function notify(deps: Pick<Deps, 'db' | 'events' | 'pusher'>, items: NewNotice[]) {
  // запись пачки и чтение настроек — в одной транзакции: сбой посередине не оставит половину пачки
  const created = await deps.db.transaction(tx => createNotices(tx, items))
  announceNotices(deps, created)
  return created
}

/** Комментарий остался пустым в ветке: уведомления о нём больше не нужны. */
export const forgetNotices = (db: DbOrTx, commentId: string) => q.deleteNoticesOfComment(db, commentId)

// ── лента ─────────────────────────────────────────────────────────────────────

export async function listNotices(deps: Pick<Deps, 'db'>, viewer: Viewer, limit = LIST_MAX): Promise<Notification[]> {
  const rows = await q.listNotices(deps.db, viewer.id, limit)
  return rows.map((n): Notification => {
    const base = { id: n.id, kind: n.kind as Kind, createdAt: unix(n.createdAt), read: n.readAt !== null }
    if (n.kind === 'brew') {
      const title = typeof n.data.title === 'string' ? n.data.title : null
      const text = typeof n.data.text === 'string' ? n.data.text : ''
      return {
        ...base, actor: null, recipe: null, commentId: null, title, text,
        brew: n.brewId ? { id: n.brewId, name: n.brewName ?? '' } : null,
      }
    }
    return {
      ...base,
      actor: n.actorId ? { id: n.actorId, name: n.actorName, avatar: avatarUrl(n.actorId, n.actorAvatarVersion ?? 0, n.actorHasAvatar ?? false) } : null,
      recipe: n.recipeId ? { id: n.recipeId, name: n.recipeName || 'Без названия' } : null,
      commentId: n.commentId, brew: null, title: null, text: excerpt(n.commentText ?? ''),
    }
  })
}

export async function unreadCount(deps: Pick<Deps, 'db'>, viewer: Viewer) {
  return { count: await q.countUnread(deps.db, viewer.id) }
}

/** Отметить прочитанными: ids — эти (чужие и непонятные молча пропускаются), нет — все. */
export async function markRead(deps: Pick<Deps, 'db'>, viewer: Viewer, ids: string[] | null | undefined) {
  await q.markRead(deps.db, viewer.id, ids ? ids.map(parseId).filter(id => id !== null) : null)
}

export const getSettings = (deps: Pick<Deps, 'db'>, viewer: Viewer) => q.pushSettings(deps.db, viewer.id)

export interface SettingsPatch {
  pushComments?: boolean | null | undefined
  pushBrews?: boolean | null | undefined
}

export function setSettings(deps: Pick<Deps, 'db'>, viewer: Viewer, patch: SettingsPatch) {
  return q.savePushSettings(deps.db, viewer.id, {
    ...(patch.pushComments == null ? {} : { pushComments: patch.pushComments }),
    ...(patch.pushBrews == null ? {} : { pushBrews: patch.pushBrews }),
  })
}
