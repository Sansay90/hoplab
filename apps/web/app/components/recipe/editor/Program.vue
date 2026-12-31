<script setup lang="ts">
// Программа пивоварни: паузы затирания и кипячение. Закладки на кипячении здесь только видны —
// задаются в хмеле, засыпи и «Другом» (use = кипячение).
import type { Limits } from '~/types'
import type { RecipeDraft } from '@hoplab/core'
import { additionAmount, additionName, additionNote, boilGroups, mashStep, programOf, whenInBoil } from '@hoplab/core'
import { WlButton, WlIconButton, WlInput, WlSwitch } from 'legato-ui'

const draft = defineModel<RecipeDraft>({ required: true })
const props = defineProps<{ limits: Limits }>()

const GRID = '@min-[28rem]:grid @min-[28rem]:grid-cols-[1.75rem_minmax(0,1fr)_5.5rem_5.5rem_6.75rem]'

const steps = computed(() => programOf(draft.value, props.limits.boilTemp))
const groups = computed(() => boilGroups(draft.value))
const full = computed(() => steps.value.length >= props.limits.maxSteps)

function addPause() {
  const last = draft.value.mash[draft.value.mash.length - 1]
  draft.value.mash.push(mashStep(last ? Math.min(last.temp + 6, 78) : 66, last ? 10 : 60))
}

function move(i: number, delta: number) {
  const mash = draft.value.mash
  const j = i + delta
  if (j < 0 || j >= mash.length) return
  ;[mash[i], mash[j]] = [mash[j]!, mash[i]!]
}

function setBoil(on: boolean) {
  draft.value.boil = on ? { minutes: 60 } : null
}
</script>

<template>
  <RecipeSection title="Затирание и кипячение" icon="i-lucide-thermometer" :summary="programSummary(draft)">
    <template #actions>
      <WlButton class="font-sans" :disabled="full" @click="addPause">
        <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
        Пауза
      </WlButton>
    </template>

    <RecipeProfile v-if="steps.length" :steps="steps" :groups="groups" class="mb-5" />

    <div class="space-y-2 @container">
      <div class="hidden items-center gap-1.5 px-0.5 text-sm text-dimmed" :class="GRID">
        <span /><span>Шаг</span><span class="text-center">Температура</span><span class="text-center">Длительность</span><span />
      </div>

      <div v-for="(s, i) in draft.mash" :key="i" class="flex flex-wrap items-center gap-1.5" :class="GRID">
        <span class="num grid size-7 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary">{{ i + 1 }}</span>
        <WlInput v-model="s.name" :placeholder="`Пауза ${i + 1}`" size="sm" class="min-w-32 flex-1 @min-[28rem]:min-w-0" aria-label="Название шага" />
        <AppNumberInput v-model="s.temp" :controls="false" size="sm" required :min="limits.minTemp" :max="limits.maxTemp" :step="0.5" :digits="1" unit="°C" class="w-22 @min-[28rem]:w-auto" aria-label="Температура" />
        <AppNumberInput v-model="s.minutes" :controls="false" size="sm" required :min="1" :step="1" unit="мин" class="w-22 @min-[28rem]:w-auto" aria-label="Длительность" />
        <div class="flex justify-end">
          <WlIconButton icon="i-lucide-arrow-up" size="sm" :disabled="i === 0" aria-label="Выше" @click="move(i, -1)" />
          <WlIconButton icon="i-lucide-arrow-down" size="sm" :disabled="i === draft.mash.length - 1" aria-label="Ниже" @click="move(i, 1)" />
          <WlIconButton icon="i-lucide-x" size="sm" aria-label="Убрать паузу" @click="draft.mash.splice(i, 1)" />
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5 border-t border-default pt-3" :class="GRID">
        <span class="grid size-7 place-items-center rounded-full bg-error/10 text-error"><Icon name="i-lucide-flame" class="size-4" /></span>
        <WlSwitch :model-value="!!draft.boil" :disabled="!draft.boil && full" @update:model-value="setBoil">Кипячение</WlSwitch>
        <template v-if="draft.boil">
          <span class="text-center text-sm text-muted">кипение</span>
          <AppNumberInput v-model="draft.boil.minutes" :controls="false" size="sm" required :min="1" :step="1" unit="мин" class="w-22 @min-[28rem]:w-auto" aria-label="Длительность кипячения" />
          <span />
        </template>
      </div>
    </div>

    <div v-if="groups.length" class="mt-5 space-y-2 rounded-lg bg-elevated/50 p-4">
      <div class="text-sm font-medium uppercase tracking-wider text-dimmed">Закладки на кипячении</div>
      <div v-for="g in groups" :key="g.minutes" class="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
        <span class="num w-44 shrink-0 text-sm text-muted">{{ whenInBoil(g.minutes, draft.boil?.minutes) }}</span>
        <div class="flex flex-wrap gap-x-4 gap-y-1">
          <span v-for="(item, k) in g.items" :key="k" class="inline-flex items-center gap-1.5 text-sm">
            <Icon :name="additionView(item).icon" class="size-4" :class="additionView(item).tint" />
            <span class="text-highlighted">{{ additionName(item) }}</span>
            <span v-if="additionAmount(item)" class="num text-muted">{{ additionAmount(item) }}</span>
            <span v-if="additionNote(item)" class="num text-sm text-muted">·&ensp;{{ additionNote(item) }}</span>
          </span>
        </div>
      </div>
    </div>
  </RecipeSection>
</template>
