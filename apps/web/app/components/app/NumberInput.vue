<script setup lang="ts">
// Числовое поле на Legato: «−», число, «+» (WlFieldGroup). Пустое — null («не задано»), пределы и округление — при
// уходе из поля и на кнопках, запятая и точка — обе. Своё, а не WlNumberInput: у того нет пустого значения,
// а без max он обрезает всё до 99 (docs/design/legato-migration.md). Атрибуты (id, aria-*) — на само поле ввода.
import { WlButton, WlFieldGroup, WlInput } from 'legato-ui'
import { clampNumberInput, formatNumberInput, parseNumberInput, stepNumberInput } from '~/utils/numberInput'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{
  min?: number | null
  max?: number | null
  step?: number | null
  digits?: number | null
  unit?: string
  placeholder?: string
  size?: 'sm' | 'md' | 'lg'
  invalid?: boolean
  disabled?: boolean
}>(), { size: 'md' })
const model = defineModel<number | null>({ default: null })
const attrs = useAttrs()

const bounds = computed(() => ({ min: props.min, max: props.max, step: props.step, digits: props.digits }))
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
function blur() {
  focused.value = false
  const v = parseNumberInput(text.value)
  const next = v === undefined ? model.value : v === null ? null : clampNumberInput(v, bounds.value)
  model.value = next
  text.value = formatNumberInput(next, props.digits ?? 0)
}
function nudge(dir: 1 | -1) {
  model.value = stepNumberInput(model.value, dir, bounds.value)
  text.value = formatNumberInput(model.value, props.digits ?? 0)
}
function key(e: KeyboardEvent) {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  e.preventDefault()
  nudge(e.key === 'ArrowUp' ? 1 : -1)
}
const atMin = computed(() => props.min != null && model.value != null && model.value <= props.min)
const atMax = computed(() => props.max != null && model.value != null && model.value >= props.max)
const inputAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})
</script>

<template>
  <WlFieldGroup :class="attrs.class" :style="attrs.style">
    <WlButton :size="size" :disabled="disabled || atMin" aria-label="Меньше" tabindex="-1" @click="nudge(-1)">
      <template #icon><Icon name="i-lucide-minus" class="size-5" /></template>
    </WlButton>
    <WlInput
      v-bind="inputAttrs"
      :model-value="text"
      :size="size"
      :placeholder="placeholder"
      :invalid="invalid"
      :disabled="disabled"
      inputmode="decimal"
      autocomplete="off"
      class="num min-w-0 flex-1"
      @update:model-value="input"
      @focus="focused = true"
      @blur="blur"
      @keydown="key"
    >
      <template v-if="unit" #suffix><span class="text-muted">{{ unit }}</span></template>
    </WlInput>
    <WlButton :size="size" :disabled="disabled || atMax" aria-label="Больше" tabindex="-1" @click="nudge(1)">
      <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
    </WlButton>
  </WlFieldGroup>
</template>
