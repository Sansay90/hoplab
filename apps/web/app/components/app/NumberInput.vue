<script setup lang="ts">
// Числовое поле на Legato: «−», число, «+» (WlFieldGroup); controls = false — только поле (строки таблиц, замеры).
// Пустое — null («не задано»); required — пустым не бывает: стёрли и ушли — прежнее число. Запятая и точка — обе,
// значение отдаётся по мере набора, стрелки ↑ / ↓ и кнопки — на step; пределы и округление — когда ввод закончен
// (ушли из поля или Enter), после чего — commit (форму Enter отправит уже с поправленным значением).
// fixed — знаков после запятой не меньше: «1,050», «0,0». Своё, а не WlNumberInput: у того нет пустого значения,
// а без max он обрезает всё до 99 (docs/design/legato-migration.md). Атрибуты (id, aria-*) — на само поле ввода,
// class и style — на обёртку.
import { WlButton, WlFieldGroup, WlInput } from 'legato-ui'
import { clampNumberInput, formatNumberInput, parseNumberInput, stepNumberInput } from '~/utils/numberInput'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{
  min?: number | null
  max?: number | null
  step?: number | null
  digits?: number | null
  fixed?: number | null
  controls?: boolean
  required?: boolean
  unit?: string
  placeholder?: string
  size?: 'sm' | 'md' | 'lg'
  invalid?: boolean
  disabled?: boolean
}>(), { size: 'md', controls: true })
const emit = defineEmits<{ commit: [] }>()
const model = defineModel<number | null>({ default: null })
const attrs = useAttrs()

const bounds = computed(() => ({ min: props.min, max: props.max, step: props.step, digits: props.digits }))
const show = (v: number | null | undefined) => formatNumberInput(v, props.digits ?? 0, props.fixed ?? 0)
const focused = ref(false)
const text = ref(show(model.value))
// значение поменяли снаружи — поле показывает его; пока человек печатает своё «5,» — не мешаем
watch(model, (v) => {
  if (!focused.value || parseNumberInput(text.value) !== v) text.value = show(v)
})

function input(t: string) {
  text.value = t
  const v = parseNumberInput(t)
  if (v !== undefined && !(v === null && props.required)) model.value = v
}
function commit() {
  const v = parseNumberInput(text.value)
  const next = v === undefined || (v === null && props.required)
    ? model.value
    : v === null ? null : clampNumberInput(v, bounds.value)
  model.value = next
  text.value = show(next)
  emit('commit')
}
function blur() {
  focused.value = false
  commit()
}
function nudge(dir: 1 | -1) {
  model.value = stepNumberInput(model.value, dir, bounds.value)
  text.value = show(model.value)
}
function key(e: KeyboardEvent) {
  if (e.key === 'Enter') return commit()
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
  <WlFieldGroup v-if="controls" :class="attrs.class" :style="attrs.style">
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
  <WlInput
    v-else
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
