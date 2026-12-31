<script setup lang="ts">
import type { HopRow } from '@hoplab/core'
import { newHop, SEP } from '@hoplab/core'
import { WlButton, WlIconButton, WlInput } from 'legato-ui'

const rows = defineModel<HopRow[]>({ required: true })
const props = defineProps<{ boilMinutes: number | null; volume: number | null }>()

const USES = options(HOP_USES)
// одна сетка на всю таблицу, строки — её подсетки: колонка «Когда» (auto) одной ширины во всех строках и не шире,
// чем нужно (выбор фиксированной ширины, время — если оно есть хоть в одной строке); остальное — названию
const GRID = '@min-[36rem]:grid @min-[36rem]:grid-cols-[minmax(0,1fr)_3.75rem_3.75rem_auto_2.25rem] @min-[36rem]:gap-x-1.5 @min-[36rem]:gap-y-2 @min-[36rem]:space-y-0'
const ROW = '@min-[36rem]:col-span-full @min-[36rem]:grid @min-[36rem]:grid-cols-subgrid'

const total = computed(() => rows.value.reduce((a, h) => a + (h.amount ?? 0), 0))
const summary = computed(() => {
  if (!total.value) return undefined
  const perLitre = props.volume ? `${SEP}${(total.value / props.volume).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} г/л` : ''
  return `${total.value.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} г${perLitre}`
})

/** Первый хмель — на горечь, с начала кипячения; следующие — поздние. */
function add() {
  rows.value.push(newHop(rows.value.length ? 10 : props.boilMinutes ?? 60))
}
</script>

<template>
  <RecipeSection title="Хмель" icon="i-lucide-hop" :summary="summary">
    <template #actions>
      <WlButton @click="add">
        <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
        Добавить
      </WlButton>
    </template>

    <RecipeEditorEmpty v-if="!rows.length" text="Сорт, альфа-кислоты с пачки, граммы и когда закладывать." />
    <div v-else class="@container">
      <div class="space-y-2" :class="GRID">
        <div class="hidden items-center gap-1.5 px-0.5 text-sm text-dimmed" :class="ROW">
          <span>Сорт</span><span class="text-center">α, %</span><span class="text-center">г</span>
          <span>Когда</span><span />
        </div>
        <div v-for="(h, i) in rows" :key="i" class="flex flex-wrap items-center gap-1.5" :class="ROW">
          <WlInput v-model="h.name" placeholder="Magnum, Saaz, Citra…" size="sm" class="min-w-32 flex-1 @min-[36rem]:min-w-0" aria-label="Сорт">
            <template #prefix>
              <Icon name="i-lucide-hop" class="size-4 text-success" />
            </template>
          </WlInput>
          <AppNumberInput v-model="h.alpha" :controls="false" size="sm" :min="0" :max="100" :step="0.1" :digits="1" placeholder="—" class="w-16 @min-[36rem]:w-auto" aria-label="Альфа-кислоты, %" />
          <AppNumberInput v-model="h.amount" :controls="false" size="sm" :min="0" :step="1" :digits="1" placeholder="—" class="w-16 @min-[36rem]:w-auto" aria-label="Масса, г" />
          <div class="flex w-full min-w-0 items-center gap-1.5 @min-[36rem]:contents">
            <RecipeEditorWhen v-model:use="h.use" v-model:minutes="h.minutes" v-model:day="h.day" v-model:gravity="h.gravity" :items="USES" select-class="@min-[36rem]:w-38 @min-[36rem]:flex-none" class="min-w-0 flex-1" />
            <WlIconButton icon="i-lucide-x" size="sm" aria-label="Убрать" @click="rows.splice(i, 1)" />
          </div>
        </div>
      </div>
    </div>
  </RecipeSection>
</template>
