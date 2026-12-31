<script setup lang="ts">
import { gravityIn, sgFromPlato } from '@hoplab/core'
// Плотность в единицах пивовара (°P или SG), хранится в SG — как все плотности. Поле для строк таблиц редактора.
const value = defineModel<number | null | undefined>({ required: true })
defineProps<{ placeholder?: string; label?: string }>()
const prefs = usePreferencesStore()

const plato = computed(() => prefs.gravityUnit === 'plato')
const shown = computed(() => (value.value == null ? null : gravityIn(value.value, prefs.gravityUnit)))
function set(v: number | null | undefined) {
  value.value = v == null ? null : plato.value ? Math.round(sgFromPlato(v) * 10000) / 10000 : v
}
</script>

<template>
  <AppNumberInput
    :model-value="shown"
    :controls="false"
    size="sm"
    :min="plato ? -5 : 0.98"
    :max="plato ? 40 : 1.2"
    :step="plato ? 0.1 : 0.001"
    :digits="plato ? 1 : 3"
    :fixed="plato ? 1 : 3"
    :placeholder="placeholder ?? (plato ? '°P' : 'SG')"
    :aria-label="label ?? 'Плотность'"
    @update:model-value="set"
  />
</template>
