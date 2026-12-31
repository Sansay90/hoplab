// SQL раздела: пользователи, сессии, ссылки из писем, аватары. Прав и HTTP здесь нет.
import { and, asc, count, eq, getTableColumns, gt, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm'
import { authTokens, recipes, sessions, userAvatars, users } from '../db/schema'
import type { Db } from '../db/client'
import type { LinkKind } from './tokens'

/** Пользователь и есть ли у него аватар (байты — в user_avatars, версия — в users). */
const accountColumns = {
  ...getTableColumns(users),
  hasAvatar: sql<boolean>`exists (select 1 from ${userAvatars} where ${userAvatars.userId} = ${users.id})`.as('has_avatar'),
}
export type Account = typeof users.$inferSelect & { hasAvatar: boolean }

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

async function accountById(db: Db, id: string): Promise<Account | null> {
  const [row] = await db.select(accountColumns).from(users).where(eq(users.id, id))
  return row ?? null
}

export async function accountByEmail(db: Db, email: string): Promise<Account | null> {
  const [row] = await db.select(accountColumns).from(users).where(eq(users.email, email))
  return row ?? null
}

/** Первые два пользователя (хватает, чтобы понять «единственный ли»). */
export async function firstUsers(db: Db) {
  return db.select().from(users).orderBy(asc(users.createdAt)).limit(2)
}

export async function nickTaken(db: Db, nickKey: string, exceptId?: string) {
  const where = exceptId ? and(eq(users.nameKey, nickKey), ne(users.id, exceptId)) : eq(users.nameKey, nickKey)
  const [row] = await db.select({ id: users.id }).from(users).where(where).limit(1)
  return row !== undefined
}

export interface NewAccount {
  email: string
  passwordHash: string
  name: string | null
  nameKey: string | null
  /** undefined — роль не менять (у нового — по умолчанию user). */
  role?: 'user' | 'admin'
}

/** Новый пользователь или (claim) владелец данных до входа. Успели раньше (почта или ник заняты) — 'duplicate'. */
export async function saveAccount(db: Db, data: NewAccount, claim?: string): Promise<Account | 'duplicate'> {
  const values = {
    email: data.email, passwordHash: data.passwordHash, name: data.name, nameKey: data.nameKey,
    ...(data.role ? { role: data.role } : {}),
  }
  try {
    const [row] = claim
      ? await db.update(users).set(values).where(eq(users.id, claim)).returning({ id: users.id })
      : await db.insert(users).values(values).returning({ id: users.id })
    return (row && await accountById(db, row.id)) || 'duplicate'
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

/**
 * Сменить роль. Последнего администратора не разжаловать — проверка и запись в одной транзакции под блокировкой
 * строк администраторов (иначе двое разжалуют друг друга разом).
 */
export async function changeRole(db: Db, id: string, role: 'user' | 'admin') {
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update')
    if (!user || user.email === null) return 'not_found' as const
    if (user.role === 'admin' && role !== 'admin') {
      const admins = await tx.select({ id: users.id }).from(users).where(eq(users.role, 'admin')).for('update')
      if (admins.length <= 1) return 'last_admin' as const
    }
    await tx.update(users).set({ role }).where(eq(users.id, id))
    const [owned] = await tx.select({ n: count() }).from(recipes).where(eq(recipes.userId, id))
    return { user: { ...user, role }, recipes: owned?.n ?? 0 }
  })
}

// ── сессии ────────────────────────────────────────────────────────────────────

export async function insertSession(db: Db, row: { userId: string; tokenHash: string; userAgent: string | null; expiresAt: Date }) {
  await db.insert(sessions).values(row)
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

/** Подтвердить почту по ссылке → пользователь или null (ссылка не годится). */
export async function confirmEmail(db: Db, tokenHash: string, now: Date) {
  const userId = await db.transaction(async (tx) => {
    const id = await useLinkToken(tx, tokenHash, 'verify', now)
    if (id) await tx.update(users).set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, ${now.toISOString()}::timestamptz)` }).where(eq(users.id, id))
    return id
  })
  return userId ? accountById(db, userId) : null
}

/** Новый пароль по ссылке: прежние входы закрываются, почта считается подтверждённой → пользователь или null. */
export async function resetPassword(db: Db, tokenHash: string, passwordHash: string, now: Date) {
  const userId = await db.transaction(async (tx) => {
    const id = await useLinkToken(tx, tokenHash, 'reset', now)
    if (!id) return null
    await tx.update(users).set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, ${now.toISOString()}::timestamptz)` })
      .where(eq(users.id, id))
    await tx.delete(sessions).where(eq(sessions.userId, id))
    return id
  })
  return userId ? accountById(db, userId) : null
}
