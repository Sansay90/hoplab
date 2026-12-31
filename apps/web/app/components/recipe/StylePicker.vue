<script setup lang="ts">
// Стиль рецепта: BJCP 2021 (поиск по коду и названию) или авторский — без рамок стиля, с необязательным названием.
import type { StyleRef } from '~/types'
import { SEP } from '@hoplab/core'
import { WlInput, WlSegmented, WlSelect } from 'legato-ui'

const model = defineModel<StyleRef | null>({ required: true })

const custom = ref(!!model.value && !model.value.code)
watch(model, (s) => { if (s) custom.value = !s.code })

// список по категориям BJCP: группа — категория, пункт — «5B · Kölsch»
const groups = computed(() => {
  const byCategory = new Map<string, { label: string; value: string }[]>()
  for (const s of STYLES) {
    const list = byCategory.get(s.category) ?? []
    list.push({ label: `${s.code}${SEP}${s.name}`, value: styleKey(s) })
    byCategory.set(s.category, list)
  }
  return [...byCategory].map(([label, items]) => ({ label, items }))
})

const selected = computed({
  get: () => { const s = styleOf(model.value); return s ? styleKey(s) : null },
  set: (value: string | null) => { const s = styleByKey(value); model.value = s ? { code: s.code, name: s.name } : null },
})

const customName = computed({
  get: () => (model.value && !model.value.code ? model.value.name : ''),
  set: (name: string) => { model.value = { code: null, name } },
})

const KINDS = [{ label: 'BJCP', value: 'bjcp' }, { label: 'Авторский', value: 'custom' }]
const kind = computed({
  get: () => (custom.value ? 'custom' : 'bjcp'),
  set: (v: string | null) => setCustom(v === 'custom'),
})

function setCustom(on: boolean) {
  if (on === custom.value) return
  custom.value = on
  model.value = on ? { code: null, name: '' } : null
}
</script>

<template>
  <div class="flex flex-wrap gap-2">
    <WlSegmented v-model="kind" :options="KINDS" class="shrink-0" aria-label="Стиль: BJCP или авторский" />
    <WlInput v-if="custom" v-model="customName" placeholder="Название стиля — необязательно" aria-label="Название стиля" class="min-w-48 flex-1" />
    <WlSelect
      v-else
      v-model="selected"
      :options="groups"
      option-group-label="label"
      option-group-children="items"
      option-label="label"
      option-value="value"
      filter
      clearable
      placeholder="Выберите стиль"
      aria-label="Стиль BJCP"
      :pt="{ filterInput: { placeholder: 'Код или название: 5B, Kölsch…' }, overlay: { class: 'min-w-80!' } }"
      class="min-w-48 flex-1"
    />
  </div>
</template>
