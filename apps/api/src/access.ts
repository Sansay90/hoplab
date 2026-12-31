// Роли и права — в одном месте (спецификация — service/app/access.py); интерфейс только прячет недоступные кнопки,
// решает сервис.
//
// | что можно                                                        | гость | пользователь | админ |
// |------------------------------------------------------------------|:-----:|:------------:|:-----:|
// | смотреть опубликованные рецепты и их фото                        |  да   |      да      |  да   |
// | свои рецепты: создать, править, удалить, добавить фото           |       |      да      |  да   |
// | опубликовать свой рецепт (почта подтверждена)                    |       |      да      |  да   |
// | своя пивоварня, оборудование, варки, уведомления                 |       |      да      |  да   |
// | читать обсуждение видимого рецепта                               |  да   |      да      |  да   |
// | написать комментарий, голосовать (не за своё)                    |       |      да      |  да   |
// | править свой комментарий; удалить свой (админ — любой)           |       |      да      |  да   |
// | снять с публикации или удалить чужой опубликованный рецепт, фото |       |              |  да   |
// | пользователи и их роли                                           |       |              |  да   |
//
// Администратор — роль admin и подтверждённая почта: роль даётся при регистрации (адрес из ADMIN_EMAILS, у себя на ПК —
// первый) или другим администратором, а права появляются, только когда почта подтверждена ссылкой из письма.
// Чужие личные рецепты не видит никто, администратор тоже: это частные данные.
// Пользователь — строка users или null (гость); права зависят только от этих трёх полей.
import type { User } from './db'

export const USER = 'user'
export const ADMIN = 'admin'
export type Role = typeof USER | typeof ADMIN

export const PRIVATE = 'private'
export const PUBLIC = 'public'

/** Кто спрашивает: пользователь или null — гость. */
export type Actor = Pick<User, 'id' | 'role' | 'emailVerifiedAt'> | null
/** Что права знают о рецепте: чей и кому виден. */
export interface RecipeAccess {
  userId: string
  visibility: string
}

/** Кто спрашивает про своё (оборудование, партии): правам нужен только id — так же спрашивает и агент пивоварни,
 *  у которого есть лишь владелец. */
export type Owner = Pick<User, 'id'> | null

/** Что права знают о комментарии: чей и удалён ли. */
export interface CommentAccess {
  userId: string
  deletedAt: Date | null
}

/** Что права знают об оборудовании и других личных записях: чьё. */
export interface OwnedAccess {
  userId: string
}

/** Роль admin без подтверждённой почты прав не даёт: кто угодно мог зарегистрироваться на чужой адрес из списка.
 *  Защиту последнего администратора (changeRole в auth/queries.ts) SQL повторяет это правило — менять только вместе. */
export function isAdmin(user: Actor) {
  return user !== null && user.role === ADMIN && user.emailVerifiedAt !== null
}

/** Подтверждение почты включает права администратора (роль admin, почта ещё не подтверждена): пароль и сессии,
 *  выданные до него, могли достаться тому, кто зарегистрировался на чужой адрес из списка, — их отзывают. */
export function verifyActivatesAdmin(user: Exclude<Actor, null>) {
  return user.role === ADMIN && user.emailVerifiedAt === null
}

/** Данные, заведённые до входа (учётка без почты, владелец установки «у себя на ПК»), переходят учётке, когда почта
 *  подтверждена (ссылкой из письма или новым паролем по ссылке) и это включает ей права администратора — роль даётся
 *  при регистрации адресу из ADMIN_EMAILS, без списка у себя на ПК — первому. Только если администратора с
 *  подтверждённой почтой ещё нет (takeOverPreLogin в auth/queries.ts повторяет это в SQL — менять вместе): данные
 *  достаются первому администратору установки, а не любому, кого назначат позже. До подтверждения они не видны. */
export function inheritsPreLoginData(user: Exclude<Actor, null>) {
  return verifyActivatesAdmin(user)
}

/** Роль, которую видит сам человек (`/auth/me`): admin — только с правами администратора. */
export const effectiveRole = (user: Actor): Role => (isAdmin(user) ? ADMIN : USER)

/** Виден ли рецепт человеку по id (получатель уведомления, не обязательно вошедший сейчас): опубликованный или свой.
 *  Лента уведомлений (notifications/queries.ts) повторяет это правило в SQL — менять только вместе. */
export function canViewAs(userId: string | null, recipe: RecipeAccess) {
  return recipe.visibility === PUBLIC || (userId !== null && recipe.userId === userId)
}

export function canView(user: Actor, recipe: RecipeAccess) {
  return canViewAs(user?.id ?? null, recipe)
}

export function canEdit(user: Actor, recipe: RecipeAccess) {
  return user !== null && recipe.userId === user.id
}

/** Чужой опубликованный рецепт: снять с публикации, удалить, убрать фото. */
export function canModerate(user: Actor, recipe: RecipeAccess) {
  return user !== null && isAdmin(user) && recipe.visibility === PUBLIC && recipe.userId !== user.id
}

export function canPublish(user: Actor) {
  return user !== null && user.emailVerifiedAt !== null
}

/** Править можно свой неудалённый комментарий. */
export function canEditComment(user: Actor, comment: CommentAccess) {
  return user !== null && comment.userId === user.id && comment.deletedAt === null
}

/** Удалить — автор или администратор (любой комментарий; рецепт при этом не модерируется). */
export function canDeleteComment(user: Actor, comment: Pick<CommentAccess, 'userId'>) {
  return user !== null && (comment.userId === user.id || isAdmin(user))
}

/** Голосовать за комментарий — вошедший, но не за свой. */
export function canVoteComment(user: Actor, comment: Pick<CommentAccess, 'userId'>) {
  return user !== null && comment.userId !== user.id
}

/** Своё оборудование: смотреть, менять, удалять — только владелец (администратор тоже: это частные данные). */
export function canManageEquipment(user: Owner, item: OwnedAccess) {
  return user !== null && item.userId === user.id
}

/** Своя партия: смотреть, вести журнал, удалить — только её пивовар (администратор тоже нет: это частные данные). */
export function canManageBrew(user: Owner, brew: OwnedAccess) {
  return user !== null && brew.userId === user.id
}
