// Смысл раздела: регистрация, вход, сессии, ссылки из писем, профиль, администратор (спецификация — service/app/auth/).
//
// Кто администратор. Сервис в интернете (задан APP_URL): ADMIN_EMAILS — почты администраторов, остальные регистрируются
// пользователями. Установка у себя (APP_URL пуст): без ADMIN_EMAILS администратор — первый зарегистрировавшийся.
// Регистрация даёт роль, права администратора — только с подтверждённой почтой (isAdmin в access.ts).
// Данные, заведённые до входа (базы старых установок «у себя на ПК»), принадлежат пользователю без почты. Регистрация
// его не трогает никогда: почту ему назначает оператор командой `owner` (assignOwner), пароль владелец задаёт через
// «Забыли пароль» — так данные не достаются тому, кто зарегистрировался первым или на чужой адрес.
import { ADMIN, USER, effectiveRole, isAdmin, verifyActivatesAdmin } from '../access'
import type { Actor, Role } from '../access'
import type { Deps } from '../deps'
import { AppError, Conflict, Forbidden, Invalid, NotFound, TooMany, Unauthorized } from '../errors'
import { parseId } from '../ids'
import { resetLetter, verifyLetter } from '../mail'
import type { Throttle } from '../throttle'
import { prepareAvatar } from './avatar'
import { TAKEN, checkNick, nickKey } from './nick'
import { checkPassword, dummyHash, hashPassword, verifyPassword } from './passwords'
import * as q from './queries'
import type { Account } from './queries'
import type { AdminUser, Brewer, Me } from './schemas'
import { DAY_MS, SESSION_DAYS, SESSION_TOUCH_S, TOKEN_TTL_MS, hashToken, newToken } from './tokens'
import type { LinkKind } from './tokens'

export type { Account }

type Auth = Pick<Deps, 'db' | 'config' | 'mailer' | 'limits'>

/** Откуда пришёл запрос: адрес клиента, браузер и то, что нужно для адреса сайта в письме. */
export interface Source {
  ip: string
  userAgent?: string
  /** Заголовок Origin, если был. */
  origin?: string
  /** схема://хост запроса — запасной адрес сайта у себя на ПК. */
  base: string
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

/** Почта строчными буквами; Invalid — на адрес не похоже. */
function normalizeEmail(email: string | null | undefined) {
  const clean = (email ?? '').trim().toLowerCase()
  if ([...clean].length > 254 || !EMAIL.test(clean)) throw new Invalid('похоже, в адресе почты ошибка')
  return clean
}

export function toMe(user: Account): Me {
  return {
    id: user.id,
    email: user.email ?? '',
    name: user.name,
    avatar: avatarUrl(user.id, user.avatarVersion, user.hasAvatar),
    emailVerified: user.emailVerifiedAt !== null,
    role: effectiveRole(user),
  }
}

export const avatarUrl = (id: string, version: number, has: boolean) => has ? `/api/avatars/${id}?v=${version}` : null
const unix = (date: Date) => date.getTime() / 1000

// ── лимиты и адрес сайта ──────────────────────────────────────────────────────

function tooMany(waitS: number): never {
  throw new TooMany(`слишком много попыток — попробуйте через ${Math.max(1, Math.round(waitS / 60))} мин`)
}

/**
 * Засчитать попытку по каждой паре (лимит, ключ); где лимит исчерпан — 429 (и ни одна не засчитана). Проверка и
 * запись — без await между ними, поэтому параллельные запросы не проходят разом. Возвращает «вернуть попытки».
 */
function throttle(...pairs: [Throttle, string][]) {
  const wait = Math.max(...pairs.map(([limiter, key]) => limiter.wait(key)))
  if (wait) tooMany(wait)
  const taken = pairs.map(([limiter, key]) => [limiter, key, limiter.add(key)] as const)
  return () => {
    for (const [limiter, key, at] of taken) limiter.release(key, at)
  }
}

/**
 * Адрес сайта для ссылок в письмах. Без APP_URL — только адрес на этом же ПК: иначе подставной заголовок отправил бы
 * ссылку сброса пароля на чужой сайт.
 */
function siteUrl(config: Deps['config'], source: Source) {
  if (config.siteUrl) return config.siteUrl
  const origin = source.origin || source.base
  if (config.trustedOrigin.test(origin)) return origin
  throw new AppError('на сервере не задан APP_URL — адрес сайта для ссылок в письмах', 500)
}

// ── сессии ────────────────────────────────────────────────────────────────────

/** Новая сессия: токен для cookie и строка для базы (в ней — только хэш токена). */
function newSession(userAgent?: string) {
  const token = newToken()
  return {
    token,
    row: {
      tokenHash: hashToken(token),
      userAgent: (userAgent ?? '').slice(0, 300) || null,
      expiresAt: new Date(Date.now() + SESSION_DAYS * DAY_MS),
    },
  }
}

/** Пользователь по токену из cookie (или null) и продлена ли сессия сейчас — тогда продлевается и cookie. */
export async function lookupSession(deps: Pick<Deps, 'db'>, token: string | undefined) {
  if (!token) return { user: null, renewed: false }
  const row = await q.sessionByHash(deps.db, hashToken(token))
  const now = new Date()
  if (!row || row.session.expiresAt <= now) return { user: null, renewed: false }
  const staleBefore = new Date(now.getTime() - SESSION_TOUCH_S * 1000)
  // дешёвая проверка по уже прочитанной строке; решает условный UPDATE — при двух запросах сразу продлит один
  const renewed = row.session.lastSeenAt < staleBefore
    && await q.touchSession(deps.db, row.session.id, now, staleBefore, new Date(now.getTime() + SESSION_DAYS * DAY_MS))
  return { user: row.user, renewed }
}

/** Ночная чистка истёкших сессий: таблица не растёт вечно. Запускает планировщик (шаг 5 плана) → сколько удалено. */
export const purgeExpiredSessions = (deps: Pick<Deps, 'db'>) => q.deleteExpiredSessions(deps.db, new Date())

export async function logout(deps: Pick<Deps, 'db'>, token: string | undefined) {
  if (token) await q.deleteSession(deps.db, hashToken(token))
}

// ── ссылки из писем ───────────────────────────────────────────────────────────

async function issueLinkToken(deps: Pick<Deps, 'db'>, userId: string, kind: LinkKind) {
  const token = newToken()
  await q.insertLinkToken(deps.db, { userId, kind, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + TOKEN_TTL_MS[kind]) })
  return token
}

async function sendVerify(deps: Auth, base: string, user: Account) {
  const link = `${base}/verify?token=${await issueLinkToken(deps, user.id, 'verify')}`
  deps.mailer.send(user.email ?? '', ...verifyLetter(user.email ?? '', link))
}

const EMAIL_TAKEN = 'эта почта уже зарегистрирована — войдите или восстановите пароль'
const STALE_LINK = 'ссылка устарела или уже использована — запросите новую'

// ── вход ──────────────────────────────────────────────────────────────────────

export interface RegisterInput { email: string; password: string; name?: string | null }

/** Новый пользователь → пользователь и токен сессии. */
export async function register(deps: Auth, input: RegisterInput, source: Source) {
  throttle([deps.limits.signupsByIp, `ip:${source.ip}`])
  const base = siteUrl(deps.config, source) // до записи: без адреса для ссылки регистрировать нельзя
  const { adminEmails: admins } = deps.config
  const local = !deps.config.siteUrl

  const email = normalizeEmail(input.email)
  checkPassword(input.password)
  const nick = input.name?.trim() ? checkNick(input.name) : null
  if ((await q.accountByEmail(deps.db, email))) {
    throw new Invalid(EMAIL_TAKEN) // дёшево отказываем до scrypt; под блокировкой регистрации проверка повторится
  }

  /** Станет ли регистрирующийся администратором; решается под блокировкой, по свежим данным. */
  const role = (existing: q.Owner[]): Role | undefined => {
    if (admins.size > 0) return admins.has(email) ? ADMIN : USER
    // установка у себя: администратор — первый; до него может быть только учётка без почты (данные до входа)
    const [first] = existing
    if (local && (existing.length === 0 || (existing.length === 1 && first?.email === null))) return ADMIN
    return undefined
  }

  const session = newSession(source.userAgent)
  const verifyToken = newToken()
  const saved = await q.registerAccount(
    deps.db,
    { email, passwordHash: await hashPassword(input.password), name: nick, nameKey: nick ? nickKey(nick) : null },
    role,
    session.row,
    { tokenHash: hashToken(verifyToken), expiresAt: new Date(Date.now() + TOKEN_TTL_MS.verify) },
  )
  if (saved === 'email_taken') throw new Invalid(EMAIL_TAKEN)
  if (saved === 'nick_taken') throw new Invalid(TAKEN)
  if (saved === 'duplicate') throw new Invalid('почта или ник уже заняты — проверьте и попробуйте ещё раз')

  // письмо — только после записи: вернулась ошибка — аккаунта нет, и ссылки на него тоже
  deps.mailer.send(email, ...verifyLetter(email, `${base}/verify?token=${verifyToken}`))
  return { user: saved.user, token: session.token }
}

/** Почему команда `owner` не назначила почту — текст для оператора (команда печатает его и выходит с кодом 1). */
export class OwnerError extends Error {}

/**
 * Команда оператора `owner <почта>`: единственной учётке без почты (данные, заведённые до входа) — эта почта, не
 * подтверждённая и без пароля; роль admin — если адрес в ADMIN_EMAILS или список пуст. Дальше владелец на сайте —
 * «Забыли пароль»: новый пароль по ссылке подтверждает почту. → id учётки (не меняется).
 */
export async function assignOwner(deps: Pick<Deps, 'db' | 'config'>, emailInput: string) {
  let email: string
  try {
    email = normalizeEmail(emailInput)
  } catch (e) {
    if (e instanceof Invalid) throw new OwnerError(`${emailInput} — не похоже на адрес почты`)
    throw e
  }
  const { adminEmails: admins } = deps.config
  const done = await q.assignPreLoginEmail(deps.db, email, admins.size === 0 || admins.has(email) ? ADMIN : undefined)
  if (done === 'none') throw new OwnerError('учётки без почты нет — данные до входа уже у владельца или их не было')
  if (done === 'many') throw new OwnerError('учёток без почты несколько — непонятно, чьи данные; назначьте почту вручную в базе')
  if (done === 'email_taken') throw new OwnerError(`почта ${email} уже занята другой учёткой`)
  return done.id
}

/** Пользователь по почте и паролю или null. По времени ответа не понять, есть ли такая почта. */
async function authenticate(deps: Pick<Deps, 'db'>, email: string, password: string) {
  let user: Account | null = null
  try {
    user = await q.accountByEmail(deps.db, normalizeEmail(email))
  } catch (e) {
    if (!(e instanceof Invalid)) throw e
  }
  const ok = await verifyPassword(password, user?.passwordHash ?? dummyHash())
  return user && user.passwordHash && ok ? user : null
}

export async function login(deps: Auth, input: { email: string; password: string }, source: Source) {
  // попытка резервируется ДО проверки пароля, иначе пачка параллельных запросов пройдёт мимо лимита;
  // удачный вход резерв возвращает: считаются только неудачные попытки
  const giveBack = throttle(
    [deps.limits.failedByIp, `ip:${source.ip}`],
    [deps.limits.failedByEmail, `email:${input.email.trim().toLowerCase()}`],
  )
  const user = await authenticate(deps, input.email, input.password)
  if (!user) throw new Unauthorized('неверная почта или пароль')
  const session = newSession(source.userAgent)
  // пароль могли сменить между проверкой и входом (сброс по ссылке): тогда это неверный пароль, резерв остаётся
  if (!await q.startSessionIfPasswordSame(deps.db, user.id, user.passwordHash ?? '', session.row)) {
    throw new Unauthorized('неверная почта или пароль')
  }
  giveBack()
  return { user, token: session.token }
}

/**
 * Подтвердить почту по ссылке. current — сессия, с которой пришёл запрос (или null). Если подтверждение включает права
 * администратора (verifyActivatesAdmin), то пришёл запрос с сессии этой же учётки — человек знает пароль и владеет
 * ящиком: отзываются только её остальные сессии; иначе — все сессии и пароль (passwordReset: задать заново через
 * «Забыли пароль»). Обычной учётке — ничего не отзывается.
 */
export async function verifyEmail(deps: Pick<Deps, 'db'>, token: string, current: { userId: string; sessionToken: string } | null) {
  const done = await q.confirmEmail(deps.db, hashToken(token), new Date(), (user) => {
    if (!verifyActivatesAdmin(user)) return null
    return current?.userId === user.id
      ? { keepSession: hashToken(current.sessionToken), dropPassword: false }
      : { keepSession: null, dropPassword: true }
  })
  if (!done) throw new Invalid(STALE_LINK)
  return { ...toMe(done.user), passwordReset: done.revoked?.dropPassword ?? false }
}

export async function resendVerify(deps: Auth, user: Account, source: Source) {
  if (user.emailVerifiedAt !== null) return
  throttle([deps.limits.lettersByEmail, `email:${user.email}`])
  await sendVerify(deps, siteUrl(deps.config, source), user)
}

/** Отвечает одинаково, есть такая почта или нет. */
export async function forgot(deps: Auth, emailInput: string, source: Source) {
  const email = emailInput.trim().toLowerCase()
  throttle([deps.limits.lettersByIp, `ip:${source.ip}`], [deps.limits.lettersByEmail, `email:${email}`])
  const base = siteUrl(deps.config, source)
  let user: Account | null = null
  try {
    user = await q.accountByEmail(deps.db, normalizeEmail(email))
  } catch (e) {
    if (!(e instanceof Invalid)) throw e
  }
  if (user?.email) {
    const link = `${base}/reset?token=${await issueLinkToken(deps, user.id, 'reset')}`
    deps.mailer.send(user.email, ...resetLetter(link))
  }
}

/** Новый пароль по ссылке из письма: прежние входы закрываются → пользователь и токен новой сессии. */
export async function resetPassword(deps: Auth, input: { token: string; password: string }, source: Source) {
  checkPassword(input.password)
  const now = new Date()
  const tokenHash = hashToken(input.token)
  // негодная ссылка отсекается дёшево, до scrypt: поток таких запросов не должен занимать пул потоков
  if (!await q.linkIsAlive(deps.db, tokenHash, 'reset', now)) throw new Invalid(STALE_LINK)
  const session = newSession(source.userAgent)
  const user = await q.resetPassword(deps.db, tokenHash, await hashPassword(input.password), session.row, now)
  if (!user) throw new Invalid(STALE_LINK) // ссылку успели использовать, пока считался хэш
  return { user, token: session.token }
}

// ── профиль ───────────────────────────────────────────────────────────────────

/** Сменить ник. Invalid — не подходит или занят. */
export async function setName(deps: Pick<Deps, 'db'>, user: Account, name: string) {
  const nick = checkNick(name)
  if (await q.nickTaken(deps.db, nickKey(nick), user.id)) throw new Invalid(TAKEN)
  const saved = await q.renameUser(deps.db, user.id, nick, nickKey(nick))
  if (saved === 'duplicate') throw new Invalid(TAKEN)
  return saved
}

/** Поставить аватар из присланной картинки; Unsupported — не картинка. */
export async function setAvatar(deps: Pick<Deps, 'db' | 'images'>, user: Account, image: Buffer) {
  return saved(await q.saveAvatar(deps.db, user.id, await deps.images.run(() => prepareAvatar(image))))
}

export async function removeAvatar(deps: Pick<Deps, 'db'>, user: Account) {
  return saved(await q.saveAvatar(deps.db, user.id, null))
}

/** Пользователь исчез посреди запроса (удалён) — как будто и не входил. */
function saved(user: Account | null) {
  if (!user) throw new Unauthorized('войдите')
  return user
}

/** Сама картинка — видна всем, и гостю. */
export async function avatarImage(deps: Pick<Deps, 'db'>, uid: string) {
  const id = parseId(uid)
  const data = id ? await q.avatarData(deps.db, id) : null
  if (!data) throw new NotFound('аватара нет')
  return data
}

/** Страница пивовара: ник, аватар, с какого времени на сайте, сколько опубликованных рецептов. Почты здесь нет. */
export async function brewer(deps: Pick<Deps, 'db'>, nick: string): Promise<Brewer> {
  const found = await q.brewerByNickKey(deps.db, nickKey(nick.trim()))
  const name = found?.user.name
  if (!found || !name) throw new NotFound('пивовар не найден')
  const { user } = found
  return {
    id: user.id, name, avatar: avatarUrl(user.id, user.avatarVersion, user.hasAvatar),
    joinedAt: unix(user.createdAt), recipes: found.recipes,
  }
}

// ── администратор ─────────────────────────────────────────────────────────────

const adminView = (u: { id: string; email: string | null; name: string | null; role: string; emailVerifiedAt: Date | null; createdAt: Date }, recipes: number): AdminUser => ({
  id: u.id, email: u.email ?? '', name: u.name, role: u.role as Role,
  emailVerified: u.emailVerifiedAt !== null, createdAt: unix(u.createdAt), recipes,
})

function requireAdminViewer(viewer: Actor) {
  if (viewer === null) throw new Unauthorized('войдите')
  if (!isAdmin(viewer)) throw new Forbidden('нужны права администратора')
}

/** Зарегистрированные пользователи для администратора, старые первыми. */
export async function listUsers(deps: Pick<Deps, 'db'>, viewer: Account | null) {
  requireAdminViewer(viewer)
  return (await q.usersWithRecipeCounts(deps.db)).map(row => adminView(row.user, row.recipes))
}

/** Сменить роль. NotFound — нет такого; Conflict — это последний администратор. */
export async function setRole(deps: Pick<Deps, 'db'>, viewer: Account | null, uid: string, role: Role) {
  requireAdminViewer(viewer)
  const id = parseId(uid)
  // право инициатора проверяется ещё раз внутри транзакции смены ролей, по свежей строке: его могли разжаловать
  // между началом запроса и очередью на блокировке
  const changed = id && viewer ? await q.changeRole(deps.db, viewer.id, requireAdminViewer, id, role) : 'not_found'
  if (changed === 'not_found') throw new NotFound('пользователь не найден')
  if (changed === 'last_admin') throw new Conflict('это последний администратор — сначала назначьте другого')
  return adminView(changed.user, changed.recipes)
}
