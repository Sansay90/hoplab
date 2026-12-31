// Токены: сессия в cookie и одноразовая ссылка из письма. Случайные 32 байта base64url (как secrets.token_urlsafe(32)),
// в базе — только SHA-256 hex (service/app/auth/sessions.py): токены, выданные Python-сервисом, остаются действующими.
import { createHash, randomBytes } from 'node:crypto'

export const SESSION_DAYS = 30
/** Продлевать сессию и cookie не чаще раза в час. */
export const SESSION_TOUCH_S = 3600
export const DAY_MS = 86_400_000
export const TOKEN_TTL_MS = { verify: 2 * DAY_MS, reset: 3_600_000 } as const
export type LinkKind = keyof typeof TOKEN_TTL_MS

export const newToken = () => randomBytes(32).toString('base64url')
export const hashToken = (token: string | undefined) => createHash('sha256').update(token ?? '', 'utf8').digest('hex')
