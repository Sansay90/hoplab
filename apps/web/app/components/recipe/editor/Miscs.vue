<script setup lang="ts">
import type { WlMenuItem } from 'legato-ui'
import type { KindOption } from '~/types/recipe'
import type { MiscRow } from '@hoplab/core'
import { ADDITION_UNITS, MISC_KINDS, newMisc } from '@hoplab/core'
import { WlButton, WlFieldGroup, WlIconButton, WlInput, WlMenu, WlSelect } from 'legato-ui'

const rows = defineModel<MiscRow[]>({ required: true })

const KINDS: KindOption<MiscRow['kind']>[] = MISC_KINDS.map(k => ({ value: k, ...ADDITION_VIEW[k] }))
const USES = options(MISC_USES)
const GRID = '@min-[43rem]:grid @min-[43rem]:grid-cols-[2.75rem_minmax(0,1fr)_10.5rem_17rem_2.75rem]'

const addItems: WlMenuItem[] = KINDS.map(k => ({
  key: k.value, label: k.label, icon: k.icon, command: () => rows.value.push(newMisc(k.value)),
}))
</script>

<template>
  <RecipeSection title="Другое" icon="i-lucide-flask-conical">
    <template #actions>
      <WlMenu popup :items="addItems" placement="bottom" align="end" aria-label="Добавить">
        <template #trigger="{ toggle, attrs }">
          <WlButton v-bind="attrs" class="font-sans" @click="toggle">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Добавить
            <Icon name="i-lucide-chevron-down" class="size-4" />
          </WlButton>
        </template>
      </WlMenu>
    </template>

    <RecipeEditorEmpty v-if="!rows.length" text="Специи, осветлители, соли, добавки и оборудование вроде чиллера." />
    <div v-else class="space-y-2 @container">
      <div class="hidden items-center gap-2 px-0.5 text-sm text-dimmed" :class="GRID">
        <span /><span>Название</span><span>Сколько</span><span>Когда</span><span />
      </div>
      <div v-for="(m, i) in rows" :key="i" class="flex flex-wrap items-center gap-2" :class="GRID">
        <RecipeEditorKindButton v-model="m.kind" :options="KINDS" />
        <!-- у оборудования количества нет — название занимает и его колонку -->
        <WlInput v-model="m.name" :placeholder="ADDITION_VIEW[m.kind].placeholder" class="min-w-40 flex-1 @min-[43rem]:min-w-0" :class="{ '@min-[43rem]:col-span-2': !ADDITION_VIEW[m.kind].measured }" aria-label="Название" />
        <WlFieldGroup v-if="ADDITION_VIEW[m.kind].measured" class="w-40 @min-[43rem]:w-auto">
          <RecipeEditorNumberCell v-model="m.amount" :min="0" :step="1" :digits="2" placeholder="—" class="flex-1" aria-label="Количество" />
          <WlSelect v-model="m.unit" :options="ADDITION_UNITS" option-label="label" option-value="value" class="w-22 shrink-0" aria-label="Единица" />
        </WlFieldGroup>
        <RecipeEditorWhen v-model:use="m.use" v-model:minutes="m.minutes" :items="USES" class="w-68 @min-[43rem]:w-auto" />
        <WlIconButton icon="i-lucide-x" aria-label="Убрать" @click="rows.splice(i, 1)" />
      </div>
    </div>
  </RecipeSection>
</template>
