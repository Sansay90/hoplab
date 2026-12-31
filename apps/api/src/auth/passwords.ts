// Пароли: scrypt, в базе — только хэш с солью и параметрами. Формат и параметры — байт в байт как у Python-сервиса
// (service/app/auth/passwords.py): `scrypt$N$r$p$соль$ключ`, base64url без «=» — старые хэши принимаются как есть.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { Invalid } from '../errors'

const PASSWORD_MIN = 8
const PASSWORD_MAX = 128
const PARAMS = { N: 2 ** 14, r: 8, p: 1 } // ~16 МБ и десятки миллисекунд на проверку
const KEY_LENGTH = 32

/**
 * Хэш-пустышка (хэш случайной строки с теми же параметрами): проверка пароля для несуществующей почты занимает
 * столько же времени, что и для настоящей.
 */
const DUMMY_HASH = 'scrypt$16384$8$1$Ei_WcmwatcpdGCmcpweWUw$eB3-jTjMLOVaj-sUsnHm2u0hcVMDLwDTcFEKxyEVbQ4'

const b64 = (bytes: Buffer) => bytes.toString('base64url')
const unb64 = (text: string) => Buffer.from(text, 'base64url')

function derive(password: string, salt: Buffer, params: { N: number; r: number; p: number }, length: number) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(Buffer.from(password, 'utf8'), salt, length, params, (error, key) => error ? reject(error) : resolve(key))
  })
}

/** Длина — в символах (как len() у Python), а не в единицах UTF-16. */
export function checkPassword(password: string | undefined) {
  const length = [...(password ?? '')].length
  if (length < PASSWORD_MIN || length > PASSWORD_MAX) {
    throw new Invalid(`пароль — от ${PASSWORD_MIN} до ${PASSWORD_MAX} символов`)
  }
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const key = await derive(password, salt, PARAMS, KEY_LENGTH)
  return `scrypt$${PARAMS.N}$${PARAMS.r}$${PARAMS.p}$${b64(salt)}$${b64(key)}`
}

/** Совпадает ли пароль с хэшем; мусор вместо хэша — нет. */
export async function verifyPassword(password: string, stored: string) {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, n, r, p, salt, key] = parts as [string, string, string, string, string, string]
  if (![n, r, p].every(value => /^\d+$/.test(value))) return false
  const expected = unb64(key)
  if (expected.length === 0) return false
  try {
    const got = await derive(password, unb64(salt), { N: Number(n), r: Number(r), p: Number(p) }, expected.length)
    return timingSafeEqual(got, expected)
  } catch {
    return false // параметры, которые scrypt не принимает (слишком большие, не степень двойки)
  }
}

export const dummyHash = () => DUMMY_HASH
