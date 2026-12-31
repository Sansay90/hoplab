// Роли и права — в одном месте (спецификация — service/app/access.py); интерфейс только прячет недоступные кнопки,
// решает сервис.
//
// | что можно                                                        | гость | пользователь | админ |
// |------------------------------------------------------------------|:-----:|:------------:|:-----:|
// | смотреть опубликованные рецепты и их фото                        |  да   |      да      |  да   |
// | свои рецепты: создать, править, удалить, добавить фото           |       |      да      |  да   |
// | опубликовать свой рецепт (почта подтверждена)                    |       |      да      |  да   |
// | своя пивоварня, оборудование, варки, уведомления                 |       |      да      |  да   |
// | снять с публикации или удалить чужой опубликованный рецепт, фото |       |              |  да   |
// | пользователи и их роли                                           |       |              |  да   |
//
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

/** Что права знают об оборудовании и других личных записях: чьё. */
export interface OwnedAccess {
  userId: string
}

export function isAdmin(user: Actor) {
  return user !== null && user.role === ADMIN
}

export function canView(user: Actor, recipe: RecipeAccess) {
  return recipe.visibility === PUBLIC || (user !== null && recipe.userId === user.id)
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

/** Своё оборудование: смотреть, менять, удалять — только владелец (администратор тоже: это частные данные). */
export function canManageEquipment(user: Owner, item: OwnedAccess) {
  return user !== null && item.userId === user.id
}

/** Своя партия: смотреть, вести журнал, удалить — только её пивовар (администратор тоже нет: это частные данные). */
export function canManageBrew(user: Owner, brew: OwnedAccess) {
  return user !== null && brew.userId === user.id
}
