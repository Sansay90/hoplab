import { describe, expect, it } from 'vitest'
import { createMailer, resetLetter, verifyLetter } from '../src/mail'

describe('почта', () => {
  it('без SMTP_HOST письмо со ссылкой пишется в журнал', () => {
    const warned: string[] = []
    const mailer = createMailer({ host: '', port: 465, user: '', password: '', from: '' }, { warn: m => void warned.push(m), error: () => {} })
    mailer.send('a@test.local', 'Тема', 'Текст со ссылкой')
    expect(warned[0]).toBe('SMTP не настроен — письмо не отправлено. Кому: a@test.local · Тема\nТекст со ссылкой')
  })

  it('тексты писем', () => {
    const [subject, text] = verifyLetter('a@test.local', 'https://x/verify?token=1')
    expect(subject).toBe('Подтвердите почту — Hoplab')
    expect(text).toContain('адрес a@test.local')
    expect(text).toContain('Ссылка действует 2 дня.')
    expect(resetLetter('https://x/reset?token=1')[1]).toContain('Ссылка действует час и сработает один раз.')
  })

  it('недоступный SMTP — ошибка в журнал, а не падение', async () => {
    const errors: string[] = []
    const mailer = createMailer({ host: '127.0.0.1', port: 1, user: '', password: '', from: 'f@test.local' }, { warn: () => {}, error: m => void errors.push(m) })
    mailer.send('a@test.local', 'Тема', 'Текст')
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(errors[0]).toMatch(/^письмо на a@test\.local не отправлено: /)
  })
})
