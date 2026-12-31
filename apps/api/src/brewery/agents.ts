// Агенты пользователей и их токены (как service/app/brewery/agents.py). Агент шлёт токен в заголовке Authorization,
// подключаясь к /api/agent; в базе — только SHA-256 hex: токены, выданные Python-сервисом, принимаются как есть.
// Привязка по короткому коду с сайта — потом (docs/roadmap.md), пока токен выдаёт команда `agents new` (src/cli/agents.ts).
import { createHash, randomBytes } from 'node:crypto'
import type { Deps } from '../deps'
import { agentByTokenHash, agentsOfUser, insertAgent, someUserIds, touchAgent as touch, userIdByEmail } from './queries'
import type { AgentRow } from './queries'

export type { AgentRow }

/** Случайных байт в токене — как secrets.token_urlsafe(32) у Python: 43 знака base64url. */
const TOKEN_BYTES = 32

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')

/** Новый агент пользователя → его токен (больше нигде не хранится). */
export async function createAgent({ db }: Pick<Deps, 'db'>, userId: string, name: string): Promise<string> {
  const token = randomBytes(TOKEN_BYTES).toString('base64url')
  await insertAgent(db, { userId, name, tokenHash: tokenHash(token) })
  return token
}

/** Агент по токену или undefined. */
export async function agentByToken({ db }: Pick<Deps, 'db'>, token: string): Promise<AgentRow | undefined> {
  if (!token) return undefined
  return agentByTokenHash(db, tokenHash(token))
}

/** Агент был на связи: при подключении и отключении. */
export async function touchAgent({ db }: Pick<Deps, 'db'>, agentId: string) {
  await touch(db, agentId, new Date())
}

export function agentsOf({ db }: Pick<Deps, 'db'>, userId: string) {
  return agentsOfUser(db, userId)
}

/** Чей агент не найти — текст для человека (команда печатает его и выходит с кодом 1). */
export class AgentOwnerError extends Error {}

/** Чей агент: пользователь по почте, а без неё — единственный. */
export async function agentOwner({ db }: Pick<Deps, 'db'>, email?: string): Promise<string> {
  if (email) {
    const id = await userIdByEmail(db, email.trim().toLowerCase())
    if (!id) throw new AgentOwnerError(`нет пользователя с почтой ${email}`)
    return id
  }
  const [only, another] = await someUserIds(db)
  if (!only) throw new AgentOwnerError('пользователей ещё нет — зарегистрируйтесь в интерфейсе')
  if (another) throw new AgentOwnerError('пользователей несколько — укажите --email')
  return only
}
