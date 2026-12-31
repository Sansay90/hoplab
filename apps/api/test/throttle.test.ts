// Лимиты попыток и пароли (service/tests/test_throttle.py).
import { describe, expect, it } from 'vitest'
import { dummyHash, hashPassword, verifyPassword } from '../src/auth/passwords'
import { createThrottle } from '../src/throttle'

describe('лимит попыток', () => {
  it('окно: исчерпан — ждать до конца окна, потом снова можно', () => {
    let now = 1000
    const throttle = createThrottle(2, 60, () => now)
    throttle.add('ip:1')
    throttle.add('ip:1')
    expect(throttle.wait('ip:1')).toBe(60)
    expect(throttle.wait('ip:2')).toBe(0)
    now += 61
    expect(throttle.wait('ip:1')).toBe(0)
  })

  it('wait попытку не засчитывает, ждать меньше по мере хода времени', () => {
    let now = 0
    const throttle = createThrottle(1, 100, () => now)
    expect(throttle.wait('k')).toBe(0)
    expect(throttle.wait('k')).toBe(0)
    throttle.add('k')
    now = 30
    expect(throttle.wait('k')).toBe(70)
  })
})

describe('резерв попытки', () => {
  it('add возвращает метку, release убирает именно эту попытку', () => {
    const throttle = createThrottle(2, 60, () => 100)
    const first = throttle.add('k')
    throttle.add('k')
    expect(throttle.wait('k')).toBe(60)
    throttle.release('k', first)
    expect(throttle.wait('k')).toBe(0)
    throttle.release('k', 12345) // такой попытки нет — ничего не меняется
    throttle.add('k')
    expect(throttle.wait('k')).toBe(60)
  })
})

describe('пароли', () => {
  it('хэш: формат scrypt$N$r$p$соль$ключ, пароль внутри не виден, проверка', async () => {
    const stored = await hashPassword('password123')
    expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[\w-]{22}\$[\w-]{43}$/)
    expect(stored).not.toContain('password123')
    expect(await verifyPassword('password123', stored)).toBe(true)
    expect(await verifyPassword('password124', stored)).toBe(false)
    expect(await verifyPassword('password123', 'мусор')).toBe(false)
    expect(await verifyPassword('password123', 'scrypt$x$8$1$aa$bb')).toBe(false)
    expect(await verifyPassword('password123', 'scrypt$3$8$1$aa$bb')).toBe(false) // N не степень двойки
  })

  it('пустышка — настоящий хэш: проверка идёт по тем же параметрам', async () => {
    expect(await verifyPassword('что-угодно', dummyHash())).toBe(false)
  })
})
