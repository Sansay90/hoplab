import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { useFormCheck } from '~/composables/useFormCheck'

const required = (s: { name: string }) => (s.name.trim() ? [] : [{ name: 'name', message: 'Введите название' }])

describe('проверка формы', () => {
  it('ошибка видна после касания поля или попытки отправить', async () => {
    const state = reactive({ name: '' })
    const check = useFormCheck(() => state, required)
    expect(check.valid.value).toBe(false)
    expect(check.error('name')).toBeUndefined()           // не трогали — не ругаемся
    check.touch('name')
    expect(check.error('name')).toBe('Введите название')
    state.name = 'Котёл'
    expect(check.error('name')).toBeUndefined()
    expect(check.valid.value).toBe(true)
  })

  it('отправка с ошибками не идёт и показывает все ошибки; reset прячет их снова', async () => {
    const state = reactive({ name: ' ' })
    const check = useFormCheck(() => state, required)
    const action = vi.fn()
    expect(await check.submit(action)).toBe(false)
    expect(action).not.toHaveBeenCalled()
    expect(check.error('name')).toBe('Введите название')
    check.reset()
    expect(check.error('name')).toBeUndefined()
    state.name = 'Ферментер'
    expect(await check.submit(action)).toBe(true)
    expect(action).toHaveBeenCalledOnce()
  })

  it('подсказка поля прячется, пока видна его ошибка', () => {
    const state = reactive({ name: '' })
    const check = useFormCheck(() => state, required)
    expect(check.hint('name', 'Как в каталоге')).toBe('Как в каталоге')   // ошибка ещё не показана
    check.touch('name')
    expect(check.hint('name', 'Как в каталоге')).toBeUndefined()
    state.name = 'Котёл'
    expect(check.hint('name', 'Как в каталоге')).toBe('Как в каталоге')
    expect(check.hint('name', undefined)).toBeUndefined()
  })
})
