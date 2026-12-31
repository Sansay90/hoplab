<script setup lang="ts">
import type { SettingsUpdate } from '~/types'
import { WlButton, WlCard, WlField } from 'legato-ui'

const brewery = useBreweryStore()
const { exec, pending } = useCommand()

// форма калибровки: заполняется значениями пивоварни, пока человек её не трогал; пустое поле — null, записать нельзя
const form = reactive<{ [K in keyof Required<SettingsUpdate>]: number | null }>({ calibration: 0, boilCompensation: 0 })
const device = computed(() => brewery.snapshot?.settings)
const changed = computed(() => !!device.value && (form.calibration !== device.value.calibration || form.boilCompensation !== device.value.boilCompensation))
const filled = computed(() => form.calibration != null && form.boilCompensation != null)
function save() {
  if (form.calibration == null || form.boilCompensation == null) return
  const body = { calibration: form.calibration, boilCompensation: form.boilCompensation }
  return exec(() => brewery.saveSettings(body), 'Калибровка записана в пивоварню')
}

function reset() {
  form.calibration = device.value?.calibration ?? 0
  form.boilCompensation = device.value?.boilCompensation ?? 0
}
// заполнить, когда настройки пивоварни пришли: снимка при открытии страницы может ещё не быть — иначе в форме нули,
// и «Записать» затёрло бы калибровку
watch(() => device.value?.calibration != null, (known, was) => { if (known && !was) reset() }, { immediate: true })
</script>

<template>
  <WlCard>
    <template #title>
      <h2 class="text-xl font-semibold text-highlighted">Калибровка датчика</h2>
    </template>
    <div class="space-y-6">
      <WlField
        v-slot="field"
        label="Калибровка температуры"
        hint="Поправка к показаниям датчика, −10…+10 °C. Подбирается по эталонному термометру."
      >
        <AppNumberInput
          :id="field.inputId"
          v-model="form.calibration"
          :min="-10"
          :max="10"
          :step="0.1"
          :digits="1"
          :fixed="1"
          unit="°C"
          class="w-56"
          :aria-describedby="field.ariaDescribedby"
        />
      </WlField>
      <WlField
        v-slot="field"
        label="Компенсация температуры кипения"
        hint="Действует выше 90 °C, 0…10 °C. Нужна, если по датчику вода кипит заметно ниже 100 °C и таймер кипячения не стартует."
      >
        <AppNumberInput
          :id="field.inputId"
          v-model="form.boilCompensation"
          :min="0"
          :max="10"
          :step="0.1"
          :digits="1"
          :fixed="1"
          unit="°C"
          class="w-56"
          :aria-describedby="field.ariaDescribedby"
        />
      </WlField>
    </div>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <WlButton variant="ghost" :disabled="!changed" @click="reset">Сбросить</WlButton>
        <WlButton
          variant="primary"
          :loading="pending"
          :disabled="!changed || !filled || !brewery.online"
          @click="save"
        >
          <template #icon><Icon name="i-lucide-save" class="size-5" /></template>
          Записать в пивоварню
        </WlButton>
      </div>
    </template>
  </WlCard>
</template>
