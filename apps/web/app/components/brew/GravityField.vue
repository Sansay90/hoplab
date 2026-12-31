<script setup lang="ts">
import type { EntryKind } from '@hoplab/core'
import { WlButton } from 'legato-ui'
// Поле плотности замера: значение — только через калькулятор (ареометр с температурой пробы, рефрактометр с WCF),
// чтобы поправки не забывались; показывает плотность в единицах пивовара. picked — значение выбрано.

const props = defineProps<{ kind: EntryKind; placeholder?: string }>()
const value = defineModel<number | null>({ default: null })   // в единицах пивовара: °P или SG
const emit = defineEmits<{ picked: [] }>()
const prefs = usePreferencesStore()

const shown = computed(() => (value.value == null ? props.placeholder ?? '—' : fixed(value.value, prefs.gravityUnit === 'plato' ? 1 : 3)))

function picked(sg: number) {
  value.value = fromStored(props.kind, sg, prefs.gravityUnit)
  emit('picked')
}
</script>

<template>
  <!-- attrs — от поповера калькулятора (aria-expanded, aria-controls…): кнопка — его настоящий «открыватель» -->
  <BrewDayGravityHelper v-slot="{ attrs }" :kind="kind" @use="picked">
    <WlButton
      v-bind="attrs"
      size="lg"
      icon-position="end"
      class="w-32 justify-between"
      :class="value == null && 'text-dimmed'"
      :aria-label="`${ENTRY_KINDS[kind].label}: ввести показание прибора`"
    >
      <template #icon><Icon name="i-lucide-calculator" class="size-5" /></template>
      <span class="num">{{ shown }}</span>
    </WlButton>
  </BrewDayGravityHelper>
</template>
