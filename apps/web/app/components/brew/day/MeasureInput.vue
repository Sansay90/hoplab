<script setup lang="ts">
// Замер прямо на месте: подпись, поле в единицах пивовара. Записывается само, когда ввод закончен — по Enter или
// когда ушли из поля (после стрелок — через паузу): кнопок нет. Обычно есть запись этого вида — её значение в поле, новое пишется
// новой записью. fresh — замер по дням (брожение): поле пустое, прошлое значение подсказкой, после записи снова пустое.
// «Сейчас» может попросить дописать введённое сразу (MEASURE_FLUSH) — перед «Дальше».
import type { BrewEntry } from '~/types'
import type { EntryKind } from '@hoplab/core'
import { fmtNumber, SEP } from '@hoplab/core'

// hint — подсказка под полем (цель pH по рецепту); рекомендуемый замер (ENTRY_KINDS optional) — с пометкой
const props = defineProps<{ brewId: string; kind: EntryKind; last?: BrewEntry | null; fresh?: boolean; hint?: string | null }>()
const emit = defineEmits<{ saved: [entry: BrewEntry] }>()
const { $api } = useNuxtApp()
const prefs = usePreferencesStore()
const { exec, pending } = useCommand()

const input = computed(() => entryInput(props.kind, prefs.gravityUnit)!)
const gravity = computed(() => ENTRY_KINDS[props.kind].unit === 'sg')

// прошлая запись — в единицах пивовара
const lastInput = computed(() => (props.last?.value != null ? fromStored(props.kind, props.last.value, prefs.gravityUnit) : null))
const value = ref<number | null>(props.fresh ? null : lastInput.value)
watch(lastInput, (v) => { value.value = props.fresh ? null : v })
const placeholder = computed(() => (props.fresh && lastInput.value != null ? fmtNumber(lastInput.value, input.value.digits) : '—'))
const saved = ref(false)                                 // записали в этот раз — зелёная галочка

// поле отдаёт значение, когда ввод закончен (Enter, ушли из поля — commit: пишем сразу) или по стрелке ↑ / ↓ —
// тогда записываем через паузу, чтобы несколько нажатий подряд дали одну запись
const DELAY_MS = 900
const CORRECT_MS = 2 * 60_000                            // вскоре после записи новое значение — поправка той же записи
let timer: ReturnType<typeof setTimeout> | null = null
let lastSaved: number | null = null
let written: { id: string; at: number } | null = null   // что записали из этого поля и когда
let inflight: Promise<unknown> | null = null
async function save() {
  if (timer) clearTimeout(timer)
  timer = null
  while (inflight) await inflight                        // запись уже идёт — дождаться, потом сверить: не дублировать
  const v = value.value
  if (v == null || v === lastSaved) return
  if (!props.fresh && lastInput.value != null && Math.abs(v - lastInput.value) < 1e-9) return
  const stored = toStored(props.kind, v, prefs.gravityUnit)
  // «12», пауза в поисках запятой, «12,5» — это одна запись 12,5, а не две точки на графике
  const fix = written && Date.now() - written.at < CORRECT_MS ? written.id : null
  const request = exec(() => (fix
    ? $api('/api/brews/{bid}/entries/{eid}', { method: 'PATCH', path: { bid: props.brewId, eid: fix }, body: { value: stored } })
    : $api('/api/brews/{bid}/entries', { method: 'POST', path: { bid: props.brewId }, body: { kind: props.kind, value: stored } })))
  inflight = request
  const entry = await request
  inflight = null
  if (!entry) return
  written = { id: entry.id, at: fix ? written!.at : Date.now() }
  saved.value = true
  lastSaved = props.fresh ? null : v
  if (props.fresh) value.value = null
  emit('saved', entry)
}
watch(value, (v) => {
  if (timer) clearTimeout(timer)
  timer = v == null ? null : setTimeout(save, DELAY_MS)
})
const flushes = inject(MEASURE_FLUSH, null)
flushes?.add(save)
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
  flushes?.delete(save)
})
</script>

<template>
  <label class="flex flex-col gap-1">
    <span class="text-sm text-muted">
      {{ ENTRY_KINDS[kind].short ?? ENTRY_KINDS[kind].label }}<template v-if="ENTRY_KINDS[kind].optional">{{ SEP }}рекомендуется</template>
    </span>
    <span class="flex items-center gap-1.5">
      <!-- плотность — только через калькулятор прибора: значение записывается сразу -->
      <BrewGravityField v-if="gravity" v-model="value" :kind="kind" :placeholder="placeholder" @picked="save" />
      <AppNumberInput
        v-else
        v-model="value"
        :controls="false"
        size="lg"
        :min="input.min"
        :max="input.max"
        :step="input.step"
        :digits="input.digits"
        :placeholder="placeholder"
        class="w-28"
        @commit="save"
      />
      <span class="w-6 text-base text-muted">{{ input.suffix }}</span>
      <span v-if="pending" class="flex items-center text-sm text-muted"><Icon name="i-lucide-loader-circle" class="size-4 animate-spin" /></span>
      <Icon v-else-if="saved" name="i-lucide-check" class="size-5 text-success" aria-label="Записано" />
      <Icon v-else-if="lastInput != null && !fresh" name="i-lucide-check" class="size-5 text-muted" aria-label="Записано раньше" />
    </span>
    <span v-if="hint" class="num text-sm text-muted">{{ hint }}</span>
  </label>
</template>
