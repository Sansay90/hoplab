<script setup lang="ts">
// Запись в журнал варки: что (по группам, в порядке варки), значение замера — в единицах пивовара, когда было,
// комментарий (у заметки — сам текст). entry — правка: вид записи не меняется; у перехода к шагу или этапу —
// только время (к какому — решают кнопки, название шага — его текст). preset — вид, выбранный со шага варочного
// дня (каждый выбор — новый объект, даже того же вида).
import type { BrewEntry } from '~/types'
import type { EntryKind } from '@hoplab/core'
import { WlButton, WlField, WlInput, WlSelect, WlTextarea } from 'legato-ui'

const props = defineProps<{ brewId: string; entry?: BrewEntry; preset?: { kind: EntryKind } | null }>()
const emit = defineEmits<{ saved: [entry: BrewEntry]; cancel: [] }>()
const { $api } = useNuxtApp()
const prefs = usePreferencesStore()
const { exec, pending } = useCommand()

const kind = ref<EntryKind>(props.entry?.kind ?? 'og')
const value = ref<number | null>(props.entry?.value != null ? fromStored(props.entry.kind, props.entry.value, prefs.gravityUnit) : null)
const when = ref(localInput(props.entry?.at ?? Date.now() / 1000, true))
// новая запись: время идёт вместе с часами, пока его не поправили руками (форма живёт со страницей часами)
let autoWhen = props.entry ? null : when.value
const clock = useNow({ interval: 30_000 })
watch(clock, () => {
  if (autoWhen != null && when.value === autoWhen) when.value = autoWhen = localInput(Date.now() / 1000, true)
})
const text = ref(props.entry?.text ?? '')

// виды записей по группам — заголовками в списке
const groups = entryKindItems().map(([head, ...items]) => ({ label: head!.label, items: items.filter(i => 'value' in i) }))
const transition = computed(() => !!props.entry && !!ENTRY_KINDS[props.entry.kind].transition)
// вид не из общего выбора («Партия вылита») — подписью, как у перехода, но комментарий правится
const own = computed(() => !!props.entry && !!ENTRY_KINDS[props.entry.kind].own)
const input = computed(() => entryInput(kind.value, prefs.gravityUnit))
const ready = computed(() => (input.value ? value.value != null : kind.value !== 'note' || !!text.value.trim()))
watch(kind, () => { value.value = null })
watch(() => props.preset, (p) => { if (p && !props.entry) kind.value = p.kind })

async function save() {
  const body = {
    value: input.value && value.value != null ? toStored(kind.value, value.value, prefs.gravityUnit) : null,
    text: transition.value ? props.entry!.text : text.value.trim() || null,
    at: autoWhen != null && when.value === autoWhen ? Date.now() / 1000 : new Date(when.value).getTime() / 1000,
  }
  const saved = await exec(() => (props.entry
    ? $api('/api/brews/{bid}/entries/{eid}', { method: 'PATCH', path: { bid: props.brewId, eid: props.entry.id }, body })
    : $api('/api/brews/{bid}/entries', { method: 'POST', path: { bid: props.brewId }, body: { kind: kind.value, ...body } })))
  if (!saved) return
  emit('saved', saved)
  if (!props.entry) {                                     // новая запись — поля готовы к следующей
    value.value = null
    text.value = ''
    when.value = autoWhen = localInput(Date.now() / 1000, true)
  }
}
</script>

<template>
  <form class="space-y-3" @submit.prevent="save">
    <div class="flex flex-wrap items-end gap-3">
      <div v-if="transition || own" class="min-w-56 flex-1 pb-2.5 text-base font-medium text-highlighted">
        {{ transition ? entry!.text || ENTRY_KINDS[entry!.kind].label : ENTRY_KINDS[entry!.kind].label }}
      </div>
      <WlField v-else v-slot="field" label="Что записать" class="min-w-56 flex-1">
        <WlSelect
          :id="field.inputId"
          :aria-labelledby="field.labelId"
          :model-value="kind"
          :options="groups"
          option-label="label"
          option-value="value"
          option-group-label="label"
          option-group-children="items"
          :disabled="!!entry"
          size="lg"
          class="w-full"
          :aria-describedby="field.ariaDescribedby"
          @update:model-value="v => { if (v) kind = v }"
        >
          <template #value="{ option }">
            <span v-if="option" class="flex min-w-0 items-center gap-2">
              <Icon :name="option.icon" class="size-5 shrink-0 text-muted" /><span class="truncate">{{ option.label }}</span>
            </span>
          </template>
          <template #option="{ option }">
            <span class="flex min-w-0 items-center gap-2">
              <Icon :name="option.icon" class="size-5 shrink-0 text-muted" /><span class="truncate">{{ option.label }}</span>
            </span>
          </template>
        </WlSelect>
      </WlField>
      <WlField v-if="input" v-slot="field" :label="input.suffix === 'л' ? 'Литров' : 'Значение'">
        <div class="flex items-center gap-2">
          <BrewGravityField v-if="ENTRY_KINDS[kind].unit === 'sg'" v-model="value" :kind="kind" />
          <AppNumberInput
            v-else
            :id="field.inputId"
            v-model="value"
            :controls="false"
            size="lg"
            :min="input.min"
            :max="input.max"
            :step="input.step"
            :digits="input.digits"
            placeholder="—"
            class="w-28"
            :aria-describedby="field.ariaDescribedby"
          />
          <span class="text-base text-muted">{{ input.suffix }}</span>
        </div>
      </WlField>
      <WlField v-slot="field" :label="transition ? 'Начат' : 'Когда'">
        <WlInput :id="field.inputId" v-model="when" type="datetime-local" size="lg" :aria-describedby="field.ariaDescribedby" />
      </WlField>
    </div>
    <!-- min-h-0: у Legato высота поля не меньше 88 px, а rows="1" — строка, растущая по тексту -->
    <WlTextarea
      v-if="!transition"
      v-model="text"
      auto-resize
      :rows="1"
      :max-rows="8"
      :placeholder="kind === 'note' ? 'Что заметили' : 'Комментарий — необязательно'"
      class="min-h-0 w-full"
    />
    <div class="flex gap-2">
      <WlButton type="submit" variant="primary" size="lg" :loading="pending" :disabled="!ready">
        <template #icon><Icon :name="entry ? 'i-lucide-check' : 'i-lucide-plus'" class="size-5" /></template>
        {{ entry ? 'Сохранить' : 'Записать' }}
      </WlButton>
      <WlButton v-if="entry" variant="ghost" size="lg" @click="emit('cancel')">Отмена</WlButton>
    </div>
  </form>
</template>
