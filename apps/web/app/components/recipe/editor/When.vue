<script setup lang="ts" generic="U extends string">
// «Когда» в таблицах ингредиентов: способ закладки и, где нужно, время — в одной ячейке, без пустых колонок.
// Кипячение — за сколько минут до конца, вирпул — сколько стоит, сухое охмеление — при какой плотности брожения
// и примерно в какой день (без плотности — в этот день).
import { WlSelect } from 'legato-ui'

const use = defineModel<U>('use', { required: true })
const minutes = defineModel<number | null>('minutes', { default: null })
const day = defineModel<number | null>('day', { default: null })
const gravity = defineModel<number | null | undefined>('gravity', { default: null })
// selectClass — ширина выбора в строке таблицы: фиксированная, чтобы свободное место уходило названию
const props = defineProps<{ items: { label: string; value: U }[]; selectClass?: string }>()
// WlSelect не выводит тип значения из обобщённого U — работаем со строками
const options = computed(() => props.items as { label: string; value: string }[])

function setUse(v: string | null) {
  if (v == null) return
  const value = v as U
  use.value = value
  if (value === 'boil' && minutes.value == null) minutes.value = 10
  if (value === 'whirlpool' && minutes.value == null) minutes.value = 20
  if (value === 'dry_hop' && day.value == null) day.value = 3
}
</script>

<template>
  <div class="flex min-w-0 gap-1.5">
    <WlSelect :model-value="use as string" :options="options" option-label="label" option-value="value" size="sm" class="min-w-0 flex-1" :class="selectClass" aria-label="Когда" @update:model-value="setUse" />
    <AppNumberInput
      v-if="use === 'boil' || use === 'whirlpool'"
      v-model="minutes"
      :controls="false"
      size="sm"
      :min="0"
      :step="1"
      unit="мин"
      class="w-20 shrink-0"
      :aria-label="use === 'boil' ? 'Минут до конца кипячения' : 'Сколько минут стоит'"
    />
    <template v-else-if="use === 'dry_hop'">
      <RecipeEditorGravityInput v-model="gravity" placeholder="при" label="При какой плотности" class="w-18 shrink-0" />
      <AppNumberInput
        v-model="day"
        :controls="false"
        size="sm"
        :min="0"
        :step="1"
        unit="дн."
        class="w-18 shrink-0"
        :aria-label="gravity != null ? 'Примерно в какой день' : 'День брожения'"
      />
    </template>
  </div>
</template>
