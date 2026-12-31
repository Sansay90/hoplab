<script setup lang="ts">
// Замер числом — без кнопок «−» / «+»: значение набирают. Как AppNumberInput: пусто — null, запятая и точка —
// обе, значение отдаётся по мере набора, стрелки вверх / вниз — на шаг; пределы и округление — когда ввод закончен
// (Enter или ушли из поля), после чего — commit (форму Enter отправит уже с поправленным значением). Своё, потому что
// у AppNumberInput кнопки не выключаются. Атрибуты (id, aria-*) — на само поле ввода, class — на обёртку.
import { WlInput } from 'legato-ui'
import { clampNumberInput, formatNumberInput, parseNumberInput, stepNumberInput } from '~/utils/numberInput'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  min?: number | null
  max?: number | null
  step?: number | null
  digits?: number | null
  placeholder?: string
  size?: 'sm' | 'md' | 'lg'
}>()
const emit = defineEmits<{ commit: [] }>()
const model = defineModel<number | null>({ default: null })
const attrs = useAttrs()

const focused = ref(false)
const text = ref(formatNumberInput(model.value, props.digits ?? 0))
// значение поменяли снаружи — поле показывает его; пока человек печатает своё «5,» — не мешаем
watch(model, (v) => {
  if (!focused.value || parseNumberInput(text.value) !== v) text.value = formatNumberInput(v, props.digits ?? 0)
})

function input(t: string) {
  text.value = t
  const v = parseNumberInput(t)
  if (v !== undefined) model.value = v
}
function commit() {
  const v = parseNumberInput(text.value)
  const next = v === undefined ? model.value : v === null ? null : clampNumberInput(v, props)
  model.value = next
  text.value = formatNumberInput(next, props.digits ?? 0)
  emit('commit')
}
function blur() {
  focused.value = false
  commit()
}
function key(e: KeyboardEvent) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  model.value = stepNumberInput(model.value, e.key === 'ArrowUp' ? 1 : -1, props)
  text.value = formatNumberInput(model.value, props.digits ?? 0)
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
    :size="size ?? 'lg'"
    :placeholder="placeholder"
    inputmode="decimal"
    autocomplete="off"
    class="num"
    :class="attrs.class"
    :style="attrs.style"
    @update:model-value="input"
    @focus="focused = true"
    @blur="blur"
    @keydown="key"
    @keydown.enter="commit"
  />
</template>
