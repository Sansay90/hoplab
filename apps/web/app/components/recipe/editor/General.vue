<script setup lang="ts">
import type { RecipeCalc, RecipeDraft } from '@hoplab/core'
import { fmtGravity } from '@hoplab/core'
import { WlCard, WlField, WlInput, WlTextarea } from 'legato-ui'
// Название, стиль, партия и описание; под ними — показатели, посчитанные по ингредиентам.

const draft = defineModel<RecipeDraft>({ required: true })
const props = defineProps<{ calc: RecipeCalc | null }>()

const prefs = usePreferencesStore()

const stats = computed(() => {
  const c = props.calc
  const n = (v: number | null | undefined, digits = 0) => (v == null ? '—' : v.toLocaleString('ru-RU', { minimumFractionDigits: digits, maximumFractionDigits: digits }))
  return [
    { label: 'OG', value: fmtGravity(c?.og, prefs.gravityUnit) },
    { label: 'FG', value: fmtGravity(c?.fg, prefs.gravityUnit), note: c?.og && c.defaultAttenuation ? `сбраживание ${c.attenuation} %` : undefined },
    { label: 'ABV', value: c?.abv == null ? '—' : `${n(c.abv, 1)} %` },
    { label: 'IBU', value: n(c?.ibu) },
    { label: 'Цвет', value: c?.ebc == null ? '—' : `${n(c.ebc)} EBC` },
  ]
})
</script>

<template>
  <WlCard :pt="{ content: { class: 'space-y-5' } }">
    <WlInput
      v-model="draft.name"
      placeholder="Название рецепта"
      aria-label="Название рецепта"
      class="w-full"
      :pt="{ root: { class: 'h-auto border-transparent bg-transparent px-0 py-1 text-2xl font-semibold text-highlighted hover:border-transparent' } }"
    />
    <!-- стиль, объём и эффективность — в строку, когда числам с кнопками хватает места; иначе стиль — отдельной строкой -->
    <div class="@container">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 @min-[44rem]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <WlField label="Стиль" class="sm:col-span-2 @min-[44rem]:col-span-1">
          <RecipeStylePicker v-model="draft.style" />
        </WlField>
        <WlField v-slot="field" label="Объём после кипячения">
          <AppNumberInput :id="field.inputId" v-model="draft.batch.volume" :min="1" :step="1" :digits="1" unit="л" placeholder="—" class="w-full" :aria-describedby="field.ariaDescribedby" />
        </WlField>
        <WlField v-slot="field" label="Эффективность">
          <AppNumberInput :id="field.inputId" v-model="draft.batch.efficiency" :min="1" :max="100" :step="1" :digits="1" unit="%" placeholder="—" class="w-full" :aria-describedby="field.ariaDescribedby" />
        </WlField>
      </div>
    </div>
    <WlField v-slot="field" label="Описание">
      <WlTextarea
        :id="field.inputId"
        v-model="draft.notes"
        placeholder="Каким получится пиво: вкус, аромат, особенности рецепта. Абзацы — через пустую строку."
        auto-resize
        :rows="3"
        :max-rows="14"
        class="w-full"
        :aria-describedby="field.ariaDescribedby"
      />
    </WlField>
    <div>
      <div class="mb-2 text-sm font-medium text-default">Расчёт по ингредиентам</div>
      <dl class="grid grid-cols-3 gap-4 rounded-lg bg-elevated/50 px-4 py-3 sm:grid-cols-5">
        <div v-for="s in stats" :key="s.label">
          <dt class="text-sm font-medium tracking-wider text-dimmed">{{ s.label }}</dt>
          <dd class="num mt-0.5 font-semibold" :class="s.value === '—' ? 'text-dimmed' : 'text-highlighted'">{{ s.value }}</dd>
          <dd v-if="s.note" class="text-sm text-dimmed">{{ s.note }}</dd>
        </div>
      </dl>
    </div>
  </WlCard>
</template>
