<script setup lang="ts">
// Число в строке таблицы редактора: то же, что AppNumberInput (пусто — null, запятая и точка, пределы и округление
// при уходе из поля, стрелки ↑/↓ — на step), но без кнопок «−»/«+»: в узких колонках засыпи, хмеля и программы
// им нет места. fixed — всегда digits знаков (плотность 1,050, а не 1,05). Атрибуты (id, aria-*) — на поле ввода.
import { WlInput } from 'legato-ui'
import { clampNumberInput, formatNumberInput, parseNumberInput, stepNumberInput } from '~/utils/numberInput'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{
  min?: number | null
  max?: number | null
  step?: number | null
  digits?: number | null
  fixed?: boolean
  required?: boolean            // пустым не бывает: стёрли и ушли — прежнее число
  unit?: string
  placeholder?: string
  size?: 'sm' | 'md' | 'lg'
  invalid?: boolean
  disabled?: boolean
}>(), { size: 'md' })
const model = defineModel<number | null | undefined>({ default: null })
const attrs = useAttrs()

const bounds = computed(() => ({ min: props.min, max: props.max, step: props.step, digits: props.digits }))
const show = (v: number | null | undefined) => (props.fixed && v != null && Number.isFinite(v)
  ? v.toLocaleString('ru-RU', { minimumFractionDigits: props.digits ?? 0, maximumFractionDigits: props.digits ?? 0, useGrouping: false })
  : formatNumberInput(v, props.digits ?? 0))

const focused = ref(false)
const text = ref(show(model.value))
// значение поменяли снаружи — поле показывает его; пока человек печатает своё «5,» — не мешаем
watch(model, (v) => {
  if (!focused.value || parseNumberInput(text.value) !== v) text.value = show(v)
})
watch(() => props.digits, () => { if (!focused.value) text.value = show(model.value) })

function input(t: string) {
  text.value = t
  const v = parseNumberInput(t)
  if (v !== undefined && !(v === null && props.required)) model.value = v
}
function blur() {
  focused.value = false
  const v = parseNumberInput(text.value)
  const next = v === undefined || (v === null && props.required)
    ? model.value ?? null
    : v === null ? null : clampNumberInput(v, bounds.value)
  model.value = next
  text.value = show(next)
}
function key(e: KeyboardEvent) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  model.value = stepNumberInput(model.value ?? null, e.key === 'ArrowUp' ? 1 : -1, bounds.value)
  text.value = show(model.value)
}
const inputAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})
</script>

<template>
  <WlInput
    v-bind="inputAttrs"
    :model-value="text"
    :size="size"
    :placeholder="placeholder"
    :invalid="invalid"
    :disabled="disabled"
    inputmode="decimal"
    autocomplete="off"
    class="num min-w-0"
    :class="attrs.class"
    :style="attrs.style"
    @update:model-value="input"
    @focus="focused = true"
    @blur="blur"
    @keydown="key"
  >
    <template v-if="unit" #suffix><span class="text-muted">{{ unit }}</span></template>
  </WlInput>
</template>
