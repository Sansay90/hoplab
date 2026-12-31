<script setup lang="ts">
import type { WlMenuItem } from 'legato-ui'
import type { KindOption } from '~/types/recipe'
import type { MiscRow } from '@hoplab/core'
import { ADDITION_UNITS, MISC_KINDS, newMisc } from '@hoplab/core'
import { WlButton, WlFieldGroup, WlIconButton, WlInput, WlMenu, WlSelect } from 'legato-ui'

const rows = defineModel<MiscRow[]>({ required: true })

const KINDS: KindOption<MiscRow['kind']>[] = MISC_KINDS.map(k => ({ value: k, ...ADDITION_VIEW[k] }))
const USES = options(MISC_USES)
// одна сетка на всю таблицу, строки — её подсетки: колонка «Когда» (auto) одной ширины во всех строках и не шире,
// чем нужно (выбор фиксированной ширины, время — если оно есть хоть в одной строке); остальное — названию
const GRID = '@min-[34rem]:grid @min-[34rem]:grid-cols-[2.25rem_minmax(0,1fr)_9rem_auto_2.25rem] @min-[34rem]:gap-x-1.5 @min-[34rem]:gap-y-2 @min-[34rem]:space-y-0'
const ROW = '@min-[34rem]:col-span-full @min-[34rem]:grid @min-[34rem]:grid-cols-subgrid'

const addItems: WlMenuItem[] = KINDS.map(k => ({
  key: k.value, label: k.label, icon: k.icon, command: () => rows.value.push(newMisc(k.value)),
}))
</script>

<template>
  <RecipeSection title="Другое" icon="i-lucide-flask-conical">
    <template #actions>
      <WlMenu popup :items="addItems" placement="bottom" align="end" aria-label="Добавить">
        <template #trigger="{ toggle, attrs }">
          <WlButton v-bind="attrs" @click="toggle">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Добавить
            <Icon name="i-lucide-chevron-down" class="size-4" />
          </WlButton>
        </template>
      </WlMenu>
    </template>

    <RecipeEditorEmpty v-if="!rows.length" text="Специи, осветлители, соли, добавки и оборудование вроде чиллера." />
    <div v-else class="@container">
      <div class="space-y-2" :class="GRID">
        <div class="hidden items-center gap-1.5 px-0.5 text-sm text-dimmed" :class="ROW">
          <span /><span>Название</span><span>Сколько</span><span>Когда</span><span />
        </div>
        <div v-for="(m, i) in rows" :key="i" class="flex flex-wrap items-center gap-1.5" :class="ROW">
          <RecipeEditorKindButton v-model="m.kind" :options="KINDS" />
          <!-- у оборудования количества нет — название занимает и его колонку -->
          <WlInput v-model="m.name" :placeholder="ADDITION_VIEW[m.kind].placeholder" size="sm" class="min-w-24 flex-1 @min-[34rem]:min-w-0" :class="{ '@min-[34rem]:col-span-2': !ADDITION_VIEW[m.kind].measured }" aria-label="Название" />
          <WlFieldGroup v-if="ADDITION_VIEW[m.kind].measured" class="w-36 @min-[34rem]:w-auto">
            <AppNumberInput v-model="m.amount" :controls="false" size="sm" :min="0" :step="1" :digits="2" placeholder="—" class="flex-1" aria-label="Количество" />
            <WlSelect v-model="m.unit" :options="ADDITION_UNITS" option-label="label" option-value="value" size="sm" class="w-19 shrink-0" aria-label="Единица" />
          </WlFieldGroup>
          <div class="flex w-full min-w-0 items-center gap-1.5 @min-[34rem]:contents">
            <RecipeEditorWhen v-model:use="m.use" v-model:minutes="m.minutes" :items="USES" select-class="@min-[34rem]:w-34 @min-[34rem]:flex-none" class="min-w-0 flex-1" />
            <WlIconButton icon="i-lucide-x" size="sm" aria-label="Убрать" @click="rows.splice(i, 1)" />
          </div>
        </div>
      </div>
    </div>
  </RecipeSection>
</template>
