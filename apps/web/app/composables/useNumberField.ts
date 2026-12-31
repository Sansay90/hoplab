import type { Ref } from 'vue'
import type { NumberBounds } from '~/utils/numberInput'
import { ref, watch } from 'vue'
import { clampNumberInput, formatNumberInput, parseNumberInput, stepNumberInput } from '~/utils/numberInput'

export interface NumberFieldOptions extends NumberBounds {
  fixed?: number | null
  required?: boolean
}

/** Состояние числового поля (AppNumberInput): текст в поле и модель. Модель меняется, только когда ввод закончен
 *  (commit — ушли из поля или Enter: в пределах и округлённое) и по шагу (nudge — стрелки, «−» / «+»); пока
 *  человек набирает «2» из «20», модель прежняя — недонабранное никуда не уходит. Значение снаружи (ответ сервиса)
 *  текст перебивает, только если человек сейчас не правит поле. */
export function useNumberField(model: Ref<number | null>, options: () => NumberFieldOptions) {
  const show = (v: number | null | undefined) => formatNumberInput(v, options().digits ?? 0, options().fixed ?? 0)
  const text = ref(show(model.value))
  const editing = ref(false)                 // текст поправлен и ещё не отдан в модель

  watch(model, (v) => {
    if (!editing.value) text.value = show(v)
  })

  function input(t: string) {
    text.value = t
    editing.value = true
  }

  /** Ввод закончен: разобрать, в пределы и округлить; не число (или пусто при required) — прежнее значение. */
  function commit() {
    const o = options()
    const v = parseNumberInput(text.value)
    const next = v === undefined || (v === null && o.required)
      ? model.value
      : v === null ? null : clampNumberInput(v, o)
    editing.value = false
    model.value = next
    text.value = show(next)
  }

  /** Шаг вверх или вниз; посреди набора — от набранного, а не от прежнего значения. */
  function nudge(dir: 1 | -1) {
    const typed = editing.value ? parseNumberInput(text.value) : undefined
    editing.value = false
    model.value = stepNumberInput(typed === undefined ? model.value : typed, dir, options())
    text.value = show(model.value)
  }

  return { text, editing, input, commit, nudge }
}
