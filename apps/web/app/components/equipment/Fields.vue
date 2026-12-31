<script setup lang="ts">
// Параметры оборудования по каталогу вида: числа — с единицей и пределами, выбор — списком, «да/нет» — переключателем.
// Подсказки — под полями: разной длины, над полями они сдвигали поля по высоте.
import type { EquipmentKindInfo } from '~/types'
import type { EquipmentValue, EquipmentValues } from '@hoplab/core'
import { WlField, WlSelect, WlSwitch } from 'legato-ui'

defineProps<{ kind: EquipmentKindInfo }>()
const values = defineModel<EquipmentValues>({ required: true })
const set = (key: string, v: EquipmentValue | undefined) => { values.value = { ...values.value, [key]: v ?? null } }
</script>

<template>
  <div v-if="kind.fields.length" class="grid gap-4 sm:grid-cols-2">
    <template v-for="f in kind.fields" :key="f.key">
      <WlField v-if="f.type === 'number'" v-slot="field" :label="f.label" :hint="f.help ?? undefined">
        <AppNumberInput
          :id="field.inputId"
          :model-value="(values[f.key] as number | null)"
          :min="f.min"
          :max="f.max"
          :step="f.step ?? 1"
          :digits="f.digits ?? 0"
          :unit="f.unit || undefined"
          placeholder="—"
          class="w-full"
          :aria-describedby="field.ariaDescribedby"
          @update:model-value="v => set(f.key, v)"
        />
      </WlField>
      <WlField v-else-if="f.type === 'select'" v-slot="field" :label="f.label" :hint="f.help ?? undefined">
        <WlSelect
          :id="field.inputId"
          :aria-labelledby="field.labelId"
          :model-value="(values[f.key] as string | null) ?? null"
          :options="f.options ?? []"
          option-label="label"
          option-value="value"
          placeholder="Не указано"
          class="w-full"
          :aria-describedby="field.ariaDescribedby"
          @update:model-value="v => set(f.key, v as string)"
        />
      </WlField>
      <WlField v-else :hint="f.help ?? undefined" class="self-end">
        <WlSwitch :model-value="!!values[f.key]" @update:model-value="v => set(f.key, v)">{{ f.label }}</WlSwitch>
      </WlField>
    </template>
  </div>
</template>
