<script setup lang="ts">
import type { FermentationRow } from '@hoplab/core'
import { fermentationStep, fmtNumber } from '@hoplab/core'
import { WlButton, WlIconButton, WlInput, WlSelect } from 'legato-ui'
// Этапы брожения: температура и когда переходить к следующему — плотность дошла до цели, плотность перестала падать
// (FG) или выдержка столько дней. У «до плотности» и «до FG» дни — примерная подсказка: для графика и напоминания
// замерить; у выдержки — само условие.

const rows = defineModel<FermentationRow[]>({ required: true })
const prefs = usePreferencesStore()

const GRID = '@min-[44.25rem]:grid @min-[44.25rem]:grid-cols-[minmax(0,1fr)_7rem_10rem_7rem_7rem_2.75rem]'
const UNTIL: { value: FermentationRow['until']; label: string }[] = [
  { value: 'gravity', label: 'до плотности' },
  { value: 'fg', label: 'до FG' },
  { value: 'days', label: 'выдержка' },
]
const NAMES = ['Основное брожение', 'Диацетиловая пауза', 'Холодное осветление']

const days = computed(() => rows.value.reduce((a, s) => a + (s.days || 0), 0))
const estimated = computed(() => rows.value.some(s => s.until !== 'days'))
const summary = computed(() => (days.value ? `${estimated.value ? '~' : ''}${fmtNumber(days.value, 1)} дн.` : undefined))

/** Первый этап — до конечной плотности, следующие — выдержка (пауза, холод). */
function add() {
  const last = rows.value[rows.value.length - 1]
  rows.value.push(last
    ? fermentationStep(last.temp, 2, NAMES[rows.value.length] ?? '', 'days')
    : fermentationStep(18, 7, NAMES[0], 'fg'))
}
function setUntil(s: FermentationRow, v: string | null) {
  if (v == null) return
  s.until = v as FermentationRow['until']
  if (s.until !== 'gravity') s.gravity = null
}
</script>

<template>
  <RecipeSection title="Брожение" icon="i-lucide-thermometer-snowflake" :summary="summary">
    <template #actions>
      <WlButton class="font-sans" @click="add">
        <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
        Этап
      </WlButton>
    </template>

    <RecipeEditorEmpty v-if="!rows.length" text="Этапы: температура и когда переходить дальше — по плотности, до конечной плотности или через столько дней." />
    <div v-else class="space-y-2 @container">
      <div class="hidden items-center gap-2 px-0.5 text-sm text-dimmed" :class="GRID">
        <span>Этап</span><span class="text-center">Температура</span><span class="text-center">Переход</span>
        <span class="text-center">Плотность, {{ prefs.gravityUnit === 'plato' ? '°P' : 'SG' }}</span><span class="text-center">Дни</span><span />
      </div>
      <div v-for="(s, i) in rows" :key="i" class="flex flex-wrap items-center gap-2" :class="GRID">
        <WlInput v-model="s.name" placeholder="Название этапа" class="min-w-40 flex-1 @min-[44.25rem]:min-w-0" aria-label="Название этапа" />
        <RecipeEditorNumberCell v-model="s.temp" :min="-2" :max="40" :step="0.5" :digits="1" required unit="°C" class="w-28 @min-[44.25rem]:w-auto" aria-label="Температура" />
        <WlSelect :model-value="s.until" :options="UNTIL" option-label="label" option-value="value" class="w-38 @min-[44.25rem]:w-auto" aria-label="Когда переходить дальше" @update:model-value="v => setUntil(s, v)" />
        <RecipeEditorGravityInput v-if="s.until === 'gravity'" v-model="s.gravity" label="До какой плотности" class="w-28 @min-[44.25rem]:w-auto" />
        <span v-else class="hidden text-center text-sm text-dimmed @min-[44.25rem]:block">—</span>
        <RecipeEditorNumberCell
          v-model="s.days"
          :min="0"
          :step="1"
          :digits="1"
          required
          unit="дн."
          class="w-26 @min-[44.25rem]:w-auto"
          :aria-label="s.until === 'days' ? 'Сколько дней держать' : 'Примерно сколько дней'"
        />
        <WlIconButton icon="i-lucide-x" aria-label="Убрать" @click="rows.splice(i, 1)" />
      </div>
      <p v-if="estimated" class="px-0.5 text-sm text-muted">Дни у «до плотности» и «до FG» — примерные.</p>
    </div>
  </RecipeSection>
</template>
