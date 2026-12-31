<script setup lang="ts">
import { WlCard, WlRadioGroup } from 'legato-ui'

const prefs = usePreferencesStore()

const GRAVITY_UNITS = [
  { label: '°P — Плато', value: 'plato' },
  { label: 'SG — удельная плотность', value: 'sg' },
] as const
</script>

<template>
  <WlCard>
    <template #title>
      <h2 class="text-xl font-semibold text-highlighted">Единицы</h2>
      <p class="mt-1 font-sans text-sm font-normal text-muted">Как показывать плотность в рецептах. Настраивается для каждого устройства отдельно.</p>
    </template>
    <WlRadioGroup
      v-model="prefs.gravityUnit"
      :options="GRAVITY_UNITS"
      option-label="label"
      option-value="value"
      legend="Плотность"
      orientation="horizontal"
    />
  </WlCard>
</template>
