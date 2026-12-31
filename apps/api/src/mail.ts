// Письма пользователям: подтверждение почты и сброс пароля (спецификация — service/app/mail.py).
//
// SMTP — SMTP_HOST, SMTP_PORT (465 — SSL, иначе STARTTLS), SMTP_USER, SMTP_PASSWORD, SMTP_FROM (по умолчанию
// SMTP_USER). Без SMTP_HOST письма не уходят: их текст со ссылкой пишется в журнал сервиса — для разработки на
// своём ПК. Перед тем как открыть регистрацию посторонним, SMTP нужно настроить. send() не ждёт почтовый сервер:
// письмо уходит в фоне, неудача пишется в журнал; ожидающих писем не больше MAX_PENDING.
import { createTransport } from 'nodemailer'
import type { Config } from './config'

/** Что умеет почта для сервисов: отправить письмо и не ждать. В тестах — ящик (test/helpers.ts). */
export interface Mailer {
  send: (to: string, subject: string, text: string) => void
}

export interface MailLog {
  warn: (message: string) => void
  error: (message: string) => void
}

const TIMEOUT_MS = 20_000
const MAX_PENDING = 100

export function createMailer(smtp: Config['smtp'], log: MailLog): Mailer {
  if (!smtp.host) {
    return {
      send: (to, subject, text) => log.warn(`SMTP не настроен — письмо не отправлено. Кому: ${to} · ${subject}\n${text}`),
    }
  }
  const transport = createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465, // 465 — сразу SSL, иначе обязательный STARTTLS
    requireTLS: smtp.port !== 465,
    auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  })
  const from = smtp.from || smtp.user
  let pending = 0
  return {
    send(to, subject, text) {
      if (pending >= MAX_PENDING) {
        log.error(`письмо на ${to} не отправлено: очередь писем переполнена`)
        return
      }
      pending++
      transport.sendMail({ from, to, subject, text })
        .catch((e: unknown) => log.error(`письмо на ${to} не отправлено: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => {
          pending--
        })
    },
  }
}

export function verifyLetter(email: string, link: string): [subject: string, text: string] {
  return [
    'Подтвердите почту — Hoplab',
    `Здравствуйте!\n\nЧтобы подтвердить адрес ${email} в Hoplab, откройте ссылку:\n${link}\n\n`
    + 'Ссылка действует 2 дня. Если вы не регистрировались, просто удалите это письмо.\n',
  ]
}

export function resetLetter(link: string): [subject: string, text: string] {
  return [
    'Новый пароль — Hoplab',
    `Здравствуйте!\n\nЧтобы задать новый пароль, откройте ссылку:\n${link}\n\n`
    + 'Ссылка действует час и сработает один раз. Если вы не просили сменить пароль, просто удалите это письмо — '
    + 'пароль останется прежним.\n',
  ]
}
