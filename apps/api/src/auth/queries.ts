// SQL раздела: пользователи, сессии, ссылки из писем, аватары. Прав и HTTP здесь нет.
import { and, asc, count, eq, getTableColumns, getTableName, gt, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm'
import {
  agents, authTokens, brews, commentVotes, comments, devices, equipment, favorites, notifications, pushSubscriptions,
  recipePhotos, recipeVotes, recipes, sessions, userAvatars, users,
} from '../db/schema'
import type { Db } from '../db/client'
import type { User } from '../db'
import type { LinkKind } from './tokens'

/** Пользователь и есть ли у него аватар (байты — в user_avatars, версия — в users). */
const accountColumns = {
  ...getTableColumns(users),
  hasAvatar: sql<boolean>`exists (select 1 from ${userAvatars} where ${userAvatars.userId} = ${users.id})`.as('has_avatar'),
}
export type Account = typeof users.$inferSelect & { hasAvatar: boolean }

/** Db или транзакция: запросы ниже работают и там, и там. */
type Runner = Pick<Db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>

// Постоянные ключи advisory-блокировок: сериализуют операции, где проверка и запись должны идти строго по очереди
// (в том числе на пустой таблице, где блокировать нечего). Блокировка снимается с концом транзакции.
const LOCK_REGISTER = 7_301_001
const LOCK_ROLES = 7_301_002
const lock = (tx: Runner, key: number) => tx.execute(sql`select pg_advisory_xact_lock(${key}::bigint)`)

const UNIQUE_VIOLATION = '23505'
const UNIQUE_EMAIL = 'users_email_key'
const UNIQUE_NICK = 'users_name_key_key'

/**
 * Нарушена уникальность (SQLSTATE 23505). Drizzle оборачивает ошибку драйвера в DrizzleQueryError, SQLSTATE лежит
 * в cause — ищем по всей цепочке. constraints — имена ограничений, которые считаются «занято»; другое — не наш случай.
 */
function isDuplicate(e: unknown, constraints: string[]): boolean {
  for (let error = e, depth = 0; typeof error === 'object' && error !== null && depth < 5; depth++) {
    if ('code' in error && error.code === UNIQUE_VIOLATION) {
      return !('constraint' in error) || typeof error.constraint !== 'string' || constraints.includes(error.constraint)
    }
    error = 'cause' in error ? error.cause : undefined
  }
  return false
}

// ── пользователи ──────────────────────────────────────────────────────────────

async function accountById(db: Runner, id: string): Promise<Account | null> {
  const [row] = await db.select(accountColumns).from(users).where(eq(users.id, id))
  return row ?? null
}

export async function accountByEmail(db: Db, email: string): Promise<Account | null> {
  const [row] = await db.select(accountColumns).from(users).where(eq(users.email, email))
  return row ?? null
}

/** Первые два пользователя (хватает, чтобы понять «единственный ли»). */
async function firstUsers(db: Runner) {
  return db.select({ id: users.id, email: users.email }).from(users).orderBy(asc(users.createdAt)).limit(2)
}

export async function nickTaken(db: Runner, nickKey: string, exceptId?: string) {
  const where = exceptId ? and(eq(users.nameKey, nickKey), ne(users.id, exceptId)) : eq(users.nameKey, nickKey)
  const [row] = await db.select({ id: users.id }).from(users).where(where).limit(1)
  return row !== undefined
}

export interface NewAccount {
  email: string
  passwordHash: string
  name: string | null
  nameKey: string | null
}

/** Первые пользователи, как их видит регистрация: хватает, чтобы понять «пусто» и «единственный без почты». */
export type Owner = Pick<User, 'id' | 'email'>
export interface SessionRow { tokenHash: string; userAgent: string | null; expiresAt: Date }
export interface LinkRow { tokenHash: string; expiresAt: Date }

/** Почта уже есть — как отказ регистрации; 'duplicate' — успели раньше (одновременный ник или почта). */
export type Registered = { user: Account } | 'email_taken' | 'nick_taken' | 'duplicate'

/**
 * Регистрация одной транзакцией: новый пользователь, сессия и ссылка подтверждения почты. Данные до входа (учётка без
 * почты) регистрация не трогает — они переходят при подтверждении почты (takeOverPreLogin). Транзакции регистраций идут
 * по очереди (advisory-блокировка, она же — на пустой таблице), поэтому выбор роли «первый / администратор» (role — по
 * свежему списку первых пользователей; undefined — по умолчанию) и запись не перебивают друг друга. Хэш пароля считают
 * до вызова: scrypt не должен держать блокировку.
 */
export async function registerAccount(
  db: Db, data: NewAccount, role: (existing: Owner[]) => 'user' | 'admin' | undefined, session: SessionRow, verify: LinkRow,
): Promise<Registered> {
  try {
    return await db.transaction(async (tx): Promise<Registered> => {
      await lock(tx, LOCK_REGISTER)
      const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, data.email))
      if (taken) return 'email_taken'
      if (data.nameKey && await nickTaken(tx, data.nameKey)) return 'nick_taken'
      const given = role(await firstUsers(tx))
      const [row] = await tx.insert(users).values({ ...data, ...(given ? { role: given } : {}) }).returning({ id: users.id })
      if (!row) return 'duplicate'
      await tx.insert(sessions).values({ ...session, userId: row.id })
      await tx.insert(authTokens).values({ ...verify, userId: row.id, kind: 'verify' })
      const user = await accountById(tx, row.id)
      return user ? { user } : 'duplicate'
    })
  } catch (e) {
    if (isDuplicate(e, [UNIQUE_EMAIL, UNIQUE_NICK])) return 'duplicate'
    throw e
  }
}

export async function renameUser(db: Db, id: string, name: string, nameKey: string): Promise<Account | 'duplicate'> {
  try {
    await db.update(users).set({ name, nameKey }).where(eq(users.id, id))
  } catch (e) {
    if (isDuplicate(e, [UNIQUE_NICK])) return 'duplicate'
    throw e
  }
  return (await accountById(db, id)) ?? 'duplicate'
}

/** Поставить (или убрать — null) аватар; версия растёт в обоих случаях: старый адрес не берётся из кеша. */
export async function saveAvatar(db: Db, id: string, data: Buffer | null) {
  await db.transaction(async (tx) => {
    if (data) {
      await tx.insert(userAvatars).values({ userId: id, data }).onConflictDoUpdate({ target: userAvatars.userId, set: { data } })
    } else {
      await tx.delete(userAvatars).where(eq(userAvatars.userId, id))
    }
    await tx.update(users).set({ avatarVersion: sql`${users.avatarVersion} + 1` }).where(eq(users.id, id))
  })
  return accountById(db, id)
}

export async function avatarData(db: Db, id: string) {
  const [row] = await db.select({ data: userAvatars.data }).from(userAvatars).where(eq(userAvatars.userId, id))
  return row?.data ?? null
}

/** Зарегистрированный пользователь по ключу ника и число его опубликованных рецептов. */
export async function brewerByNickKey(db: Db, nickKey: string) {
  const [user] = await db.select(accountColumns).from(users).where(and(eq(users.nameKey, nickKey), isNotNull(users.email)))
  if (!user) return null
  const [published] = await db.select({ n: count() }).from(recipes)
    .where(and(eq(recipes.userId, user.id), eq(recipes.visibility, 'public')))
  return { user, recipes: published?.n ?? 0 }
}

// ── администратор ─────────────────────────────────────────────────────────────

/** Зарегистрированные пользователи, старые первыми, с числом рецептов. */
export async function usersWithRecipeCounts(db: Db) {
  const counts = new Map((await db.select({ id: recipes.userId, n: count() }).from(recipes).groupBy(recipes.userId))
    .map(row => [row.id, row.n]))
  const rows = await db.select().from(users).where(isNotNull(users.email)).orderBy(asc(users.createdAt))
  return rows.map(user => ({ user, recipes: counts.get(user.id) ?? 0 }))
}

/** Кто меняет роль: строка из базы на момент блокировки (null — удалён). Решает, можно ли, вызывающий (сервис). */
export type Initiator = Pick<User, 'id' | 'role' | 'emailVerifiedAt'>

/**
 * Сменить роль. Все смены ролей идут по очереди (advisory-блокировка до блокировок строк — иначе двое, разжалующие
 * друг друга, ловят дедлок). Внутри блокировки сервис перепроверяет инициатора по свежей строке (allow бросает ошибку
 * — транзакция откатывается), и последнего администратора не разжаловать.
 */
export async function changeRole(db: Db, initiatorId: string, allow: (initiator: Initiator | null) => void, id: string, role: 'user' | 'admin') {
  return db.transaction(async (tx) => {
    await lock(tx, LOCK_ROLES)
    const [initiator] = await tx.select({ id: users.id, role: users.role, emailVerifiedAt: users.emailVerifiedAt })
      .from(users).where(eq(users.id, initiatorId))
    allow(initiator ?? null)
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update')
    if (!user || user.email === null) return 'not_found' as const
    // последний — среди тех, у кого есть права: роль admin и подтверждённая почта (isAdmin в access.ts — менять вместе)
    if (user.role === 'admin' && user.emailVerifiedAt !== null && role !== 'admin') {
      const admins = await tx.select({ id: users.id }).from(users)
        .where(and(eq(users.role, 'admin'), isNotNull(users.emailVerifiedAt))).for('update')
      if (admins.length <= 1) return 'last_admin' as const
    }
    await tx.update(users).set({ role }).where(eq(users.id, id))
    const [owned] = await tx.select({ n: count() }).from(recipes).where(eq(recipes.userId, id))
    return { user: { ...user, role }, recipes: owned?.n ?? 0 }
  })
}

// ── сессии ────────────────────────────────────────────────────────────────────

/**
 * Вход: создать сессию, только если пароль пользователя не менялся с проверки (хэш тот же). Под блокировкой строки
 * пользователя — её же берёт сброс пароля, поэтому сессия по старому паролю не переживёт сброс. false — пароль уже
 * другой (вход считается неудачным).
 */
export async function startSessionIfPasswordSame(db: Db, userId: string, passwordHash: string, session: SessionRow) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId)).for('update')
    if (!row || row.hash !== passwordHash) return false
    await tx.insert(sessions).values({ ...session, userId })
    return true
  })
}

/** Сессия по хэшу токена вместе с пользователем. */
export async function sessionByHash(db: Db, tokenHash: string) {
  const [row] = await db.select({ session: sessions, user: accountColumns }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId)).where(eq(sessions.tokenHash, tokenHash))
  return row ?? null
}

/**
 * Продлить сессию, если её не продлевали с момента `staleBefore`. Условие — в самом UPDATE: из двух одновременных
 * запросов продлит один (второй после ожидания видит новое lastSeenAt). true — продлили этим вызовом.
 */
export async function touchSession(db: Db, id: string, now: Date, staleBefore: Date, expiresAt: Date) {
  const [row] = await db.update(sessions).set({ lastSeenAt: now, expiresAt })
    .where(and(eq(sessions.id, id), lt(sessions.lastSeenAt, staleBefore))).returning({ id: sessions.id })
  return row !== undefined
}

export async function deleteSession(db: Db, tokenHash: string) {
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash))
}

/** Ночная чистка истёкших сессий (запускает планировщик, шаг 5 плана). */
export async function deleteExpiredSessions(db: Db, now: Date) {
  const gone = await db.delete(sessions).where(lt(sessions.expiresAt, now)).returning({ id: sessions.id })
  return gone.length
}

// ── ссылки из писем ───────────────────────────────────────────────────────────

export async function insertLinkToken(db: Db, row: { userId: string; kind: LinkKind; tokenHash: string; expiresAt: Date }) {
  await db.insert(authTokens).values(row)
}

/** Использовать ссылку: одним запросом, поэтому одноразовая и при гонке. Устарела или не та — null. */
async function useLinkToken(tx: Pick<Db, 'update'>, tokenHash: string, kind: LinkKind, now: Date) {
  const [row] = await tx.update(authTokens).set({ usedAt: now })
    .where(and(eq(authTokens.tokenHash, tokenHash), eq(authTokens.kind, kind), isNull(authTokens.usedAt), gt(authTokens.expiresAt, now)))
    .returning({ userId: authTokens.userId })
  return row?.userId ?? null
}

// ── данные до входа ───────────────────────────────────────────────────────────

/** Все ссылки на пользователя (внешние ключи на users.id): при переходе данных до входа они переезжают. Новая таблица
 *  со ссылкой на пользователя — сюда же (test/auth-takeover.test.ts сверяет список со схемой); уникальность, в которую
 *  входит пользователь, — разобрать в takeOverPreLogin до переезда. */
export const USER_REFS = [
  [sessions, sessions.userId], [authTokens, authTokens.userId], [userAvatars, userAvatars.userId],
  [recipes, recipes.userId], [recipePhotos, recipePhotos.userId], [favorites, favorites.userId],
  [recipeVotes, recipeVotes.userId], [comments, comments.userId], [commentVotes, commentVotes.userId],
  [agents, agents.userId], [devices, devices.userId], [equipment, equipment.userId], [brews, brews.userId],
  [notifications, notifications.userId], [notifications, notifications.actorId], [pushSubscriptions, pushSubscriptions.userId],
] as const

/**
 * Данные до входа переходят учётке id, почту которой подтверждают (в транзакции подтверждения, строка id уже под
 * замком): учётка без почты, если она одна и администратора с подтверждённой почтой ещё нет (isAdmin и
 * inheritsPreLoginData в access.ts — менять вместе), становится этой учёткой. Почта, пароль, роль и настройки — от
 * подтверждающей, ник и аватар — её, если заданы; всё, что подтверждающая успела завести до подтверждения (сессии,
 * ссылки из писем, рецепты, оборудование…), переезжает к владельцу данных, сама строка удаляется: id, на которые
 * ссылаются пивоварни, партии и история, не меняются. Две подтверждающие сразу: строка без почты — под замком,
 * вторая после ожидания видит её уже с почтой и ничего не забирает. → id, под которым учётка живёт дальше.
 */
async function takeOverPreLogin(tx: Runner, id: string): Promise<string> {
  const owners = await tx.select({ id: users.id, avatarVersion: users.avatarVersion }).from(users)
    .where(isNull(users.email)).orderBy(asc(users.id)).limit(2).for('update')
  const [owner] = owners
  if (owners.length !== 1 || !owner) return id
  const [admin] = await tx.select({ id: users.id }).from(users)
    .where(and(eq(users.role, 'admin'), isNotNull(users.emailVerifiedAt))).limit(1)
  const [me] = await tx.select().from(users).where(eq(users.id, id))
  if (admin || !me) return id
  const to = owner.id

  // уникальность с пользователем внутри: оставляем владельца данных, а аватар — новый, если он есть
  await tx.delete(favorites).where(and(eq(favorites.userId, id),
    inArray(favorites.recipeId, tx.select({ id: favorites.recipeId }).from(favorites).where(eq(favorites.userId, to)))))
  await tx.delete(recipeVotes).where(and(eq(recipeVotes.userId, id),
    inArray(recipeVotes.recipeId, tx.select({ id: recipeVotes.recipeId }).from(recipeVotes).where(eq(recipeVotes.userId, to)))))
  await tx.delete(commentVotes).where(and(eq(commentVotes.userId, id),
    inArray(commentVotes.commentId, tx.select({ id: commentVotes.commentId }).from(commentVotes).where(eq(commentVotes.userId, to)))))
  const [avatar] = await tx.select({ id: userAvatars.userId }).from(userAvatars).where(eq(userAvatars.userId, id))
  if (avatar) await tx.delete(userAvatars).where(eq(userAvatars.userId, to))
  const [main] = await tx.select({ id: equipment.id }).from(equipment).where(and(eq(equipment.userId, to), eq(equipment.main, true)))
  if (main) await tx.update(equipment).set({ main: false }).where(eq(equipment.userId, id))

  for (const [table, ref] of USER_REFS) {
    const column = sql.identifier(ref.name)
    await tx.execute(sql`update ${sql.identifier(getTableName(table))} set ${column} = ${to} where ${column} = ${id}`)
  }
  // своё стало своим: голоса за свои рецепты и комментарии и уведомления о себе самом не нужны
  await tx.delete(recipeVotes).where(and(eq(recipeVotes.userId, to),
    inArray(recipeVotes.recipeId, tx.select({ id: recipes.id }).from(recipes).where(eq(recipes.userId, to)))))
  await tx.delete(commentVotes).where(and(eq(commentVotes.userId, to),
    inArray(commentVotes.commentId, tx.select({ id: comments.id }).from(comments).where(eq(comments.userId, to)))))
  await tx.delete(notifications).where(and(eq(notifications.userId, to), eq(notifications.actorId, to)))

  await tx.delete(users).where(eq(users.id, id)) // ссылок на неё уже нет; почта и ник освобождаются
  await tx.update(users).set({
    email: me.email, passwordHash: me.passwordHash, role: me.role, emailVerifiedAt: me.emailVerifiedAt,
    pushComments: me.pushComments, pushBrews: me.pushBrews,
    ...(me.name ? { name: me.name, nameKey: me.nameKey } : {}),
    // новый адрес аватара больше обоих прежних: старая картинка не возьмётся из кеша
    ...(avatar ? { avatarVersion: owner.avatarVersion + me.avatarVersion + 1 } : {}),
  }).where(eq(users.id, to))
  return to
}

/** Что отозвать при подтверждении почты (решает сервис): все сессии, кроме keepSession (хэш токена; null — все), и
 *  пароль — тогда войти можно только через «Забыли пароль». */
export interface VerifyRevoke { keepSession: string | null; dropPassword: boolean }

/**
 * Подтвердить почту по ссылке одной транзакцией: почта подтверждена, и то, что велел revoke(пользователь под замком,
 * до подтверждения), отозвано. Порядок блокировок — строка пользователя, потом ссылка (как у сброса пароля), поэтому
 * вход по старому паролю либо успел до подтверждения (и его сессия отозвана), либо видит уже другой хэш. Пароль
 * отзывается так: хэша нет (NULL, как у владельца данных до входа) — проверка идёт по хэшу-пустышке, вход —
 * «неверная почта или пароль». Если inherit(пользователь) — в той же транзакции ему переходят данные до входа
 * (takeOverPreLogin), и дальше он живёт под id их владельца. → пользователь и что отозвано, или null (ссылка не годится).
 */
export async function confirmEmail(
  db: Db, tokenHash: string, now: Date, revoke: (user: Initiator) => VerifyRevoke | null, inherit: (user: Initiator) => boolean,
) {
  const done = await db.transaction(async (tx) => {
    const [link] = await tx.select({ userId: authTokens.userId }).from(authTokens)
      .where(and(eq(authTokens.tokenHash, tokenHash), eq(authTokens.kind, 'verify')))
    if (!link) return null
    const [user] = await tx.select({ id: users.id, role: users.role, emailVerifiedAt: users.emailVerifiedAt })
      .from(users).where(eq(users.id, link.userId)).for('update')
    const used = await useLinkToken(tx, tokenHash, 'verify', now)
    if (!used || !user) return null
    const plan = revoke(user)
    const id = inherit(user) ? await takeOverPreLogin(tx, used) : used
    await tx.update(users).set({
      emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, ${now.toISOString()}::timestamptz)`,
      ...(plan?.dropPassword ? { passwordHash: null } : {}),
    }).where(eq(users.id, id))
    if (plan) {
      await tx.delete(sessions).where(plan.keepSession === null
        ? eq(sessions.userId, id)
        : and(eq(sessions.userId, id), ne(sessions.tokenHash, plan.keepSession)))
    }
    return { id, revoked: plan }
  })
  const user = done ? await accountById(db, done.id) : null
  return done && user ? { user, revoked: done.revoked } : null
}

/** Живая ли ссылка: есть, не использована, не просрочена. Дешёвая проверка до хэширования пароля; погашает ссылку resetPassword. */
export async function linkIsAlive(db: Db, tokenHash: string, kind: LinkKind, now: Date) {
  const [row] = await db.select({ id: authTokens.id }).from(authTokens)
    .where(and(eq(authTokens.tokenHash, tokenHash), eq(authTokens.kind, kind), isNull(authTokens.usedAt), gt(authTokens.expiresAt, now)))
  return row !== undefined
}

/**
 * Новый пароль по ссылке одной транзакцией: пароль, погашение этой и остальных ссылок сброса, закрытие прежних входов,
 * новая сессия. Порядок блокировок — строка пользователя, потом ссылки (как у входа): две ссылки одного человека не
 * ждут друг друга по кругу. Почта считается подтверждённой — поэтому, если inherit(пользователь), ему, как при
 * подтверждении по ссылке, переходят данные до входа (takeOverPreLogin) → пользователь или null (ссылка не годится).
 */
export async function resetPassword(
  db: Db, tokenHash: string, passwordHash: string, session: SessionRow, now: Date, inherit: (user: Initiator) => boolean,
) {
  const userId = await db.transaction(async (tx) => {
    const [link] = await tx.select({ userId: authTokens.userId }).from(authTokens)
      .where(and(eq(authTokens.tokenHash, tokenHash), eq(authTokens.kind, 'reset')))
    if (!link) return null
    const [user] = await tx.select({ id: users.id, role: users.role, emailVerifiedAt: users.emailVerifiedAt })
      .from(users).where(eq(users.id, link.userId)).for('update')
    const used = await useLinkToken(tx, tokenHash, 'reset', now) // атомарно: параллельный сброс по той же ссылке опоздает
    if (!used || !user) return null
    const id = inherit(user) ? await takeOverPreLogin(tx, used) : used
    await tx.update(users).set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, ${now.toISOString()}::timestamptz)` })
      .where(eq(users.id, id))
    // остальные ещё живые ссылки сброса этого человека больше не нужны: иначе одна из них закрыла бы новый вход
    await tx.update(authTokens).set({ usedAt: now })
      .where(and(eq(authTokens.userId, id), eq(authTokens.kind, 'reset'), isNull(authTokens.usedAt)))
    await tx.delete(sessions).where(eq(sessions.userId, id))
    await tx.insert(sessions).values({ ...session, userId: id })
    return id
  })
  return userId ? accountById(db, userId) : null
}
