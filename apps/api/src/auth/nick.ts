// Ник: правила и ключ для сравнения (service/app/auth/profile.py). Уникален без учёта регистра и разницы «е/ё»
// (nameKey — для сравнения). Буквы — русские или латинские, не вперемешку: «Ivаn» с русской «а» не выдать за «Ivan».
import { Invalid } from '../errors'

const NICK = /^[0-9A-Za-zА-Яа-яЁё][0-9A-Za-zА-Яа-яЁё_-]{2,23}$/
const RESERVED = [
  'admin', 'administrator', 'root', 'support', 'moderator', 'hoplab', 'хоплаб', 'me', 'new', 'settings',
  'админ', 'администратор', 'модератор', 'поддержка', 'пивоварня',
]

export const TAKEN = 'этот ник занят — придумайте другой'

export const nickKey = (nick: string) => nick.toLowerCase().replaceAll('ё', 'е')

/** Ник без пробелов по краям; Invalid — не подходит по правилам. */
export function checkNick(nick: string | null | undefined) {
  const clean = (nick ?? '').trim()
  if (!NICK.test(clean)) throw new Invalid('ник — от 3 до 24 знаков: буквы, цифры, «_» и «-»; начинается с буквы или цифры')
  if (/[A-Za-z]/.test(clean) && /[А-Яа-яЁё]/.test(clean)) throw new Invalid('в нике — русские или латинские буквы, не вперемешку')
  if (RESERVED.includes(nickKey(clean))) throw new Invalid(TAKEN)
  return clean
}
