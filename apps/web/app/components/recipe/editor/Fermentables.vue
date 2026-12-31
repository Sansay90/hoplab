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
// одна сетка на всю таблицу, строки — её подсетки: колонка «Когда» (auto) одной ширины во всех строках и не шире,
// чем нужно (выбор фиксированной ширины, время — если оно есть хоть в одной строке); остальное — названию
const GRID = '@min-[36rem]:grid @min-[36rem]:grid-cols-[2.25rem_minmax(0,1fr)_4.25rem_3.75rem_2.25rem_auto_2.25rem] @min-[36rem]:gap-x-1.5 @min-[36rem]:gap-y-2 @min-[36rem]:space-y-0'
const ROW = '@min-[36rem]:col-span-full @min-[36rem]:grid @min-[36rem]:grid-cols-subgrid'

const total = computed(() => totalKg(rows.value))
const fmtKg = (kg: number) => `${kg.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} кг`
</script>

<template>
  <RecipeSection title="Засыпь" icon="i-lucide-wheat" :summary="total ? fmtKg(total) : undefined">
    <template #actions>
      <WlButton @click="rows.push(newFermentable())">
        <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
        Добавить
      </WlButton>
    </template>

    <RecipeEditorEmpty v-if="!rows.length" text="Солод, несоложёное, сахар — с массой и цветом." />
    <div v-else class="@container">
      <div class="space-y-2" :class="GRID">
        <div class="hidden items-center gap-1.5 px-0.5 text-sm text-dimmed" :class="ROW">
          <span /><span>Название</span><span class="text-center">кг</span><span class="text-center">EBC</span>
          <span class="text-right">%</span><span>Когда</span><span />
        </div>
        <div v-for="(f, i) in rows" :key="i" class="flex flex-wrap items-center gap-1.5" :class="ROW">
          <RecipeEditorKindButton v-model="f.kind" :options="KINDS" />
          <WlInput v-model="f.name" placeholder="Pilsner, Munich, Caramunich…" size="sm" class="min-w-24 flex-1 @min-[36rem]:min-w-0" aria-label="Название" />
          <AppNumberInput v-model="f.amount" :controls="false" size="sm" :min="0" :step="0.1" :digits="3" placeholder="—" class="w-20 @min-[36rem]:w-auto" aria-label="Масса, кг" />
          <AppNumberInput v-model="f.ebc" :controls="false" size="sm" :min="0" :step="1" :digits="1" placeholder="—" class="w-16 @min-[36rem]:w-auto" aria-label="Цвет, EBC" />
          <span class="num w-8 text-right text-sm text-muted @min-[36rem]:w-auto">{{ share(f.amount, total)?.toFixed(0) ?? '—' }}</span>
          <!-- «Когда» и крестик — вместе: на узком экране не разъезжаются по строкам -->
          <div class="flex min-w-60 flex-1 items-center gap-1.5 @min-[36rem]:contents">
            <RecipeEditorWhen v-model:use="f.use" v-model:minutes="f.minutes" :items="USES" select-class="@min-[36rem]:w-34 @min-[36rem]:flex-none" class="min-w-0 flex-1" />
            <WlIconButton icon="i-lucide-x" size="sm" aria-label="Убрать" @click="rows.splice(i, 1)" />
          </div>
        </div>
      </div>
    </div>
  </RecipeSection>
</template>
