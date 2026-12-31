<script setup lang="ts">
import type { YeastRow } from '@hoplab/core'
import { ADDITION_UNITS, newYeast } from '@hoplab/core'
import { WlButton, WlFieldGroup, WlIconButton, WlInput, WlSelect } from 'legato-ui'

const rows = defineModel<YeastRow[]>({ required: true })

const FORMS = options(YEAST_FORMS)
const GRID = '@min-[30rem]:grid @min-[30rem]:grid-cols-[minmax(0,1fr)_6.5rem_9rem_4rem_2.25rem]'
</script>

<template>
  <RecipeSection title="Дрожжи" icon="i-lucide-microscope">
    <template #actions>
      <WlButton class="font-sans" @click="rows.push(newYeast())">
        <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
        Добавить
      </WlButton>
    </template>

    <RecipeEditorEmpty v-if="!rows.length" text="Штамм, количество и степень сбраживания." />
    <div v-else class="space-y-2 @container">
      <div class="hidden items-center gap-1.5 px-0.5 text-sm text-dimmed" :class="GRID">
        <span>Штамм</span><span>Форма</span><span>Сколько</span><span class="text-center">Сбраж., %</span><span />
      </div>
      <div v-for="(y, i) in rows" :key="i" class="flex flex-wrap items-center gap-1.5" :class="GRID">
        <WlInput v-model="y.name" placeholder="Fermentis US-05, Lallemand Nottingham…" size="sm" class="min-w-40 flex-1 @min-[30rem]:min-w-0" aria-label="Штамм" />
        <WlSelect v-model="y.form" :options="FORMS" option-label="label" option-value="value" size="sm" class="w-28 @min-[30rem]:w-auto" aria-label="Форма" />
        <WlFieldGroup class="w-36 @min-[30rem]:w-auto">
          <AppNumberInput v-model="y.amount" :controls="false" size="sm" :min="0" :step="1" :digits="1" placeholder="—" class="flex-1" aria-label="Количество" />
          <WlSelect v-model="y.unit" :options="ADDITION_UNITS" option-label="label" option-value="value" size="sm" class="w-19 shrink-0" aria-label="Единица" />
        </WlFieldGroup>
        <div class="flex items-center gap-1.5 @min-[30rem]:contents">
          <AppNumberInput v-model="y.attenuation" :controls="false" size="sm" :min="0" :max="100" :step="1" :digits="1" placeholder="—" class="w-16 @min-[30rem]:w-auto" aria-label="Степень сбраживания, %" />
          <WlIconButton icon="i-lucide-x" size="sm" aria-label="Убрать" @click="rows.splice(i, 1)" />
        </div>
      </div>
    </div>
  </RecipeSection>
</template>
