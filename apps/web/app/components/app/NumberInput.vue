<script setup lang="ts">
// Числовое поле на Legato: «−», число, «+» (WlFieldGroup); controls = false — только поле (строки таблиц, замеры).
// Пустое — null («не задано»); required — пустым не бывает: стёрли и ушли — прежнее число. Запятая и точка — обе.
// Модель меняется, только когда ввод закончен (ушли из поля или Enter: в пределах и округлённое, затем — commit;
// форму Enter отправит уже с этим значением) и по стрелкам ↑ / ↓ и кнопкам (на step): недонабранное «2» вместо
// «20» никуда не уходит. Пока человек правит поле, значение снаружи (ответ сервиса) текст не перебивает.
// fixed — знаков после запятой не меньше: «1,050», «0,0». Своё, а не WlNumberInput: у того нет пустого значения,
// а без max он обрезает всё до 99 (docs/design/legato-migration.md). Атрибуты (id, aria-*) — на само поле ввода,
// class и style — на обёртку.
import { WlButton, WlFieldGroup, WlInput } from 'legato-ui'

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

const field = useNumberField(model, () => ({
  min: props.min, max: props.max, step: props.step, digits: props.digits, fixed: props.fixed, required: props.required,
}))
const { text } = field

function commit() {
  field.commit()
  emit('commit')
}
const nudge = field.nudge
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
      @update:model-value="field.input"
      @blur="commit"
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
    @update:model-value="field.input"
    @blur="commit"
    @keydown="key"
  >
    <template v-if="unit" #suffix><span class="text-muted">{{ unit }}</span></template>
  </WlInput>
</template>
