<script setup lang="ts">
import type { YeastRow } from '@hoplab/core'
import { ADDITION_UNITS, newYeast } from '@hoplab/core'
import { WlButton, WlFieldGroup, WlIconButton, WlInput, WlSelect } from 'legato-ui'

const rows = defineModel<YeastRow[]>({ required: true })

const FORMS = options(YEAST_FORMS)
const GRID = '@min-[40rem]:grid @min-[40rem]:grid-cols-[minmax(0,1fr)_8rem_11.5rem_5.5rem_2.75rem]'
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
      <div class="hidden items-center gap-2 px-0.5 text-sm text-dimmed" :class="GRID">
        <span>Штамм</span><span>Форма</span><span>Сколько</span><span class="text-center">Сбраж., %</span><span />
      </div>
      <div v-for="(y, i) in rows" :key="i" class="flex flex-wrap items-center gap-2" :class="GRID">
        <WlInput v-model="y.name" placeholder="Fermentis US-05, Lallemand Nottingham…" class="min-w-40 flex-1 @min-[40rem]:min-w-0" aria-label="Штамм" />
        <WlSelect v-model="y.form" :options="FORMS" option-label="label" option-value="value" class="w-30 @min-[40rem]:w-auto" aria-label="Форма" />
        <WlFieldGroup class="w-44 @min-[40rem]:w-auto">
          <RecipeEditorNumberCell v-model="y.amount" :min="0" :step="1" :digits="1" placeholder="—" class="flex-1" aria-label="Количество" />
          <WlSelect v-model="y.unit" :options="ADDITION_UNITS" option-label="label" option-value="value" class="w-22 shrink-0" aria-label="Единица" />
        </WlFieldGroup>
        <RecipeEditorNumberCell v-model="y.attenuation" :min="0" :max="100" :step="1" :digits="1" placeholder="—" class="w-20 @min-[40rem]:w-auto" aria-label="Степень сбраживания, %" />
        <WlIconButton icon="i-lucide-x" aria-label="Убрать" @click="rows.splice(i, 1)" />
      </div>
    </div>
  </RecipeSection>
</template>
