<script setup lang="ts">
// Партия: объём, эффективность и сколько всего засыпи и хмеля.
import type { Recipe } from '~/types'
import { fmtNumber, totalKg } from '@hoplab/core'
import { WlCard } from 'legato-ui'

const props = defineProps<{ recipe: Recipe }>()

const rows = computed(() => {
  const kg = totalKg(props.recipe.fermentables ?? [])
  const grams = (props.recipe.hops ?? []).reduce((a, h) => a + (h.amount ?? 0), 0)
  return [
    { label: 'Объём после кипячения', value: fmtNumber(props.recipe.batch?.volume, 1, ' л') },
    { label: 'Эффективность', value: fmtNumber(props.recipe.batch?.efficiency, 0, ' %') },
    { label: 'Засыпь', value: kg ? fmtNumber(kg, 2, ' кг') : '—' },
    { label: 'Хмель', value: grams ? fmtNumber(grams, 1, ' г') : '—' },
  ]
})
</script>

<template>
  <WlCard>
    <template #title><span class="text-sm font-medium tracking-wider text-muted uppercase">Партия</span></template>
    <dl class="space-y-2 text-base">
      <div v-for="b in rows" :key="b.label" class="flex justify-between gap-3">
        <dt class="text-muted">{{ b.label }}</dt>
        <dd class="num text-right" :class="b.value === '—' ? 'text-dimmed' : 'text-highlighted'">{{ b.value }}</dd>
      </div>
    </dl>
  </WlCard>
</template>
