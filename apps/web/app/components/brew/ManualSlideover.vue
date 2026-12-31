<script setup lang="ts">
import type { ManualMode } from '~/types'
import { WlAlert, WlButton, WlDrawer, WlField, WlSelect } from 'legato-ui'

const open = defineModel<boolean>('open', { default: false })

const brewery = useBreweryStore()
const { data: limits } = useLimits()
const { exec, pending } = useCommand()

const form = reactive<ManualMode>({ setpoint: 65, minutes: 60, watts: 2500 })
const boilTemp = computed(() => limits.value?.boilTemp ?? 100.1)
const watts = computed(() => wattOptions(limits.value ?? null))
const presets = computed(() => [52, 63, 66, 72, 78].map(t => ({ label: `${t}°`, value: t }))
  .concat({ label: 'Кипение', value: boilTemp.value }))
// числовое поле отдаёт null, когда его очистили, — тогда остаётся прежнее значение
const setNumber = (key: 'setpoint' | 'minutes') => (v: number | null) => { if (v != null) form[key] = v }

// при открытии — текущие значения пивоварни
watch(open, (isOpen) => {
  const s = brewery.snapshot
  if (!isOpen || !s) return
  if (s.setpoint != null) form.setpoint = s.setpoint
  if (s.manualMinutes) form.minutes = s.manualMinutes
  if (s.manualWatts) form.watts = s.manualWatts
})

async function apply(andStart: boolean) {
  const applied = await exec(async () => {
    await brewery.setManual({ ...form })
    if (andStart) await brewery.start()
    return true
  }, andStart ? 'Нагрев запущен' : 'Ручной режим задан')
  if (applied) open.value = false
}
</script>

<template>
  <WlDrawer v-model:visible="open" header="Ручной режим" width="28rem">
    <div class="space-y-6">
      <p class="text-base text-muted">Нагрев до уставки и выдержка заданное время.</p>

      <WlField v-slot="field" label="Температура">
        <AppNumberInput
          :id="field.inputId"
          :model-value="form.setpoint"
          :min="limits?.minTemp ?? 20"
          :max="boilTemp"
          :step="0.5"
          :digits="1"
          unit="°C"
          size="lg"
          class="w-full"
          :aria-describedby="field.ariaDescribedby"
          @update:model-value="setNumber('setpoint')"
        />
        <div class="mt-2 flex flex-wrap gap-1.5">
          <WlButton
            v-for="p in presets"
            :key="p.label"
            size="sm"
            :variant="form.setpoint === p.value ? 'soft' : 'secondary'"
            :tone="form.setpoint === p.value ? 'accent' : undefined"
            :aria-pressed="form.setpoint === p.value"
            @click="form.setpoint = p.value"
          >
            {{ p.label }}
          </WlButton>
        </div>
        <p class="mt-2 text-sm text-muted">{{ boilTemp }} °C — режим кипячения. Таймер пойдёт, когда вода дойдёт до уставки.</p>
      </WlField>

      <WlField v-slot="field" label="Время выдержки">
        <AppNumberInput
          :id="field.inputId"
          :model-value="form.minutes"
          :min="1"
          :step="1"
          unit="мин"
          size="lg"
          class="w-full"
          :aria-describedby="field.ariaDescribedby"
          @update:model-value="setNumber('minutes')"
        />
      </WlField>

      <WlField v-slot="field" label="Мощность">
        <WlSelect
          :id="field.inputId"
          v-model="form.watts"
          :options="watts"
          option-label="label"
          option-value="value"
          size="lg"
          class="w-full"
        />
      </WlField>

      <WlAlert tone="warning" title="Нагрев только с водой">Запуск без воды повредит ТЭНы.</WlAlert>
    </div>

    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <WlButton size="lg" :loading="pending" @click="apply(false)">Только задать</WlButton>
        <WlButton variant="primary" size="lg" :loading="pending" @click="apply(true)">
          <template #icon><Icon name="i-lucide-play" class="size-5" /></template>
          Задать и запустить
        </WlButton>
      </div>
    </template>
  </WlDrawer>
</template>
