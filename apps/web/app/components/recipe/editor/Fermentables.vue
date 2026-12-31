<script setup lang="ts">
import type { KindOption } from '~/types/recipe'
import type { FermentableRow } from '@hoplab/core'
import { newFermentable, share, totalKg } from '@hoplab/core'
import { WlButton, WlIconButton, WlInput } from 'legato-ui'

const rows = defineModel<FermentableRow[]>({ required: true })

const KINDS: KindOption<FermentableRow['kind']>[] = [
  { value: 'grain', label: FERMENTABLE_KINDS.grain, icon: 'i-lucide-wheat', tint: 'text-amber-500 dark:text-amber-400' },
  { value: 'adjunct', label: FERMENTABLE_KINDS.adjunct, icon: 'i-lucide-bean', tint: 'text-lime-600 dark:text-lime-400' },
  { value: 'sugar', label: FERMENTABLE_KINDS.sugar, icon: 'i-lucide-candy', tint: 'text-pink-500 dark:text-pink-400' },
  { value: 'extract', label: FERMENTABLE_KINDS.extract, icon: 'i-lucide-beaker', tint: 'text-orange-500 dark:text-orange-400' },
]
const USES = options(FERMENTABLE_USES)
const GRID = '@min-[47.5rem]:grid @min-[47.5rem]:grid-cols-[2.75rem_minmax(0,1fr)_6rem_5rem_3rem_17rem_2.75rem]'

const total = computed(() => totalKg(rows.value))
const fmtKg = (kg: number) => `${kg.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} кг`
</script>

<template>
  <RecipeSection title="Засыпь" icon="i-lucide-wheat" :summary="total ? fmtKg(total) : undefined">
    <template #actions>
      <WlButton class="font-sans" @click="rows.push(newFermentable())">
        <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
        Добавить
      </WlButton>
    </template>

    <RecipeEditorEmpty v-if="!rows.length" text="Солод, несоложёное, сахар — с массой и цветом." />
    <div v-else class="space-y-2 @container">
      <div class="hidden items-center gap-2 px-0.5 text-sm text-dimmed" :class="GRID">
        <span /><span>Название</span><span class="text-center">кг</span><span class="text-center">EBC</span>
        <span class="text-right">%</span><span>Когда</span><span />
      </div>
      <div v-for="(f, i) in rows" :key="i" class="flex flex-wrap items-center gap-2" :class="GRID">
        <RecipeEditorKindButton v-model="f.kind" :options="KINDS" />
        <WlInput v-model="f.name" placeholder="Pilsner, Munich, Caramunich…" class="min-w-40 flex-1 @min-[47.5rem]:min-w-0" aria-label="Название" />
        <RecipeEditorNumberCell v-model="f.amount" :min="0" :step="0.1" :digits="3" placeholder="—" class="w-22 @min-[47.5rem]:w-auto" aria-label="Масса, кг" />
        <RecipeEditorNumberCell v-model="f.ebc" :min="0" :step="1" :digits="1" placeholder="—" class="w-18 @min-[47.5rem]:w-auto" aria-label="Цвет, EBC" />
        <span class="num w-12 text-right text-sm text-muted @min-[47.5rem]:w-auto">{{ share(f.amount, total)?.toFixed(0) ?? '—' }}</span>
        <RecipeEditorWhen v-model:use="f.use" v-model:minutes="f.minutes" :items="USES" class="w-68 @min-[47.5rem]:w-auto" />
        <WlIconButton icon="i-lucide-x" aria-label="Убрать" @click="rows.splice(i, 1)" />
      </div>
    </div>
  </RecipeSection>
</template>
