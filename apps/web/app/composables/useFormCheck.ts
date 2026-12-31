import { computed, ref } from 'vue'

/** Ошибка поля — как у проверок проекта (checkEmail, checkNick, checkNewPassword): { name, message }. */
export interface FieldError { name: string; message: string }

/** Проверка формы на Legato: ошибки считаются из состояния, а показываются у поля, которое
 *  уже трогали (touch — при уходе из поля), и у всех полей после попытки отправить. Отправка с ошибками не идёт.
 *  В разметке: <WlField :hint="check.hint('name', 'Подсказка')" :error="check.error('name')"> и
 *  @blur="check.touch('name')" у поля; <form @submit.prevent="check.submit(save)">. */
export function useFormCheck<T>(state: () => T, validate: (s: T) => FieldError[]) {
  const touched = ref<string[]>([])
  const tried = ref(false)
  const errors = computed(() => validate(state()))
  const valid = computed(() => !errors.value.length)

  /** Текст ошибки поля, если её пора показать; иначе undefined (WlField тогда без ошибки). */
  function error(name: string) {
    if (!tried.value && !touched.value.includes(name)) return undefined
    return errors.value.find(e => e.name === name)?.message
  }
  /** Подсказка поля — пока у него не видно ошибки: WlField показал бы обе (а «Не короче 8 символов» — дважды). */
  function hint(name: string, text: string | undefined) {
    return error(name) ? undefined : text
  }
  function touch(name: string) {
    if (!touched.value.includes(name)) touched.value = [...touched.value, name]
  }
  /** Отправить: показать все ошибки; без ошибок — выполнить action. Вернёт, выполнялось ли. */
  async function submit(action: () => unknown) {
    tried.value = true
    if (!valid.value) return false
    await action()
    return true
  }
  /** Форма открыта заново — ошибки снова прячутся до касания. */
  function reset() {
    touched.value = []
    tried.value = false
  }

  return { errors, valid, error, hint, touch, submit, reset }
}
