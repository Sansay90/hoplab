<script setup lang="ts" generic="K extends string">
// Тип строки — иконкой в цвет типа; по нажатию — меню с выбором (отмечен текущий).
import type { WlMenuItem } from 'legato-ui'
import type { KindOption } from '~/types/recipe'
import { WlIconButton, WlMenu } from 'legato-ui'

const props = defineProps<{ options: KindOption<K>[] }>()
const model = defineModel<K>({ required: true })

const current = computed(() => props.options.find(o => o.value === model.value) ?? props.options[0]!)
const items = computed<WlMenuItem[]>(() => props.options.map(o => ({
  key: o.value,
  label: o.label,
  icon: o.icon,
  type: 'radio' as const,
  checked: o.value === model.value,
  command: () => { model.value = o.value },
})))
</script>

<template>
  <WlMenu popup :items="items" placement="bottom" align="start" :aria-label="`Тип: ${current.label}`">
    <template #trigger="{ toggle, attrs }">
      <WlIconButton v-bind="attrs" :icon="current.icon" size="sm" :class="current.tint" :aria-label="`Тип: ${current.label}`" @click="toggle" />
    </template>
  </WlMenu>
</template>
