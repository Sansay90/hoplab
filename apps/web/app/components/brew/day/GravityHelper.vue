<script setup lang="ts">
import type { EntryKind } from '@hoplab/core'
import type { WlSegmentedOption } from 'legato-ui'
import { DEFAULT_WCF, fmtGravity, hydrometerSg, refractometerPlato, sgFromPlato } from '@hoplab/core'
import { WlButton, WlField, WlIconButton, WlInput, WlPopover, WlSegmented } from 'legato-ui'
// Пересчёт показания прибора в плотность для записи: ареометр — с поправкой на температуру пробы (откалиброван на
// 20 °C), рефрактометр — Brix с поправкой на сусло (WCF; только несброженное — в пиве спирт искажает показание).
// «Подставить» — значение уходит в поле замера и записывается. Прибор запоминается. Кнопка, которая открывает
// калькулятор, — слот (по умолчанию — значок калькулятора; aria-атрибуты окна — в attrs слота).

const props = defineProps<{ kind: EntryKind }>()
const emit = defineEmits<{ use: [sg: number] }>()
const prefs = usePreferencesStore()

const open = ref(false)                               // окно открыто — его события open / close
const pop = useTemplateRef('pop')
const trigger = useTemplateRef('trigger')               // обёртка кнопки: после «Подставить» фокус — обратно на неё
const POP_PT = { root: { style: '--wl-popover-width: 20rem' } }   // у Legato 280 px — поля в нём тесные
const readingId = useId()
const canRefract = computed(() => UNFERMENTED.has(props.kind))
type Instrument = 'hydrometer' | 'refractometer'
const mode = ref<Instrument>('hydrometer')
const MODES: WlSegmentedOption<Instrument>[] = [{ label: 'Ареометр', value: 'hydrometer' }, { label: 'Рефрактометр', value: 'refractometer' }]
// поля — текстом: результат пересчитывается на каждый символ (числовое поле отдаёт значение только на blur)
const readingText = ref('')
const sampleText = ref('20')
const wcfText = ref(String(Number(prefs.wcf) || DEFAULT_WCF).replace('.', ','))
const num = (t: string) => {
  const n = Number(t.trim().replace(',', '.'))
  return t.trim() === '' || !Number.isFinite(n) ? null : n
}
const reading = computed(() => num(readingText.value))
const sampleC = computed(() => num(sampleText.value))
const wcf = computed(() => num(wcfText.value))
const plato = computed(() => prefs.gravityUnit === 'plato')

const result = computed(() => {
  const r = reading.value
  if (r == null) return null
  if (mode.value === 'refractometer') {
    return wcf.value && wcf.value >= 0.9 && wcf.value <= 1.2 && r > 0 && r < 40 ? sgFromPlato(refractometerPlato(r, wcf.value)) : null
  }
  const sg = plato.value ? sgFromPlato(r) : r
  const t = sampleC.value
  return sg > 0.98 && sg < 1.2 && t != null && t >= 0 && t <= 80 ? hydrometerSg(sg, t) : null
})

watch(open, (on) => {
  if (!on) return
  readingText.value = ''
  mode.value = canRefract.value && prefs.gravityInstrument === 'refractometer' ? 'refractometer' : 'hydrometer'
  nextTick(() => document.getElementById(readingId)?.focus())   // сразу вводить показание
})

function use() {
  if (result.value == null) return
  if (mode.value === 'refractometer' && wcf.value) prefs.wcf = String(wcf.value)
  if (canRefract.value) prefs.gravityInstrument = mode.value
  emit('use', result.value)
  pop.value?.hide()
  // окно закрыли не Escape, а подстановкой — Legato фокус не возвращает: иначе он остался бы в никуда (на body)
  nextTick(() => trigger.value?.querySelector<HTMLElement>('button, [tabindex]')?.focus())
}
</script>

<template>
  <WlPopover ref="pop" placement="bottom" :pt="POP_PT" aria-label="Пересчитать показание прибора" @open="open = true" @close="open = false">
    <!-- открывает клик по тому, что в слоте: кнопку сюда передаёт поле плотности (BrewGravityField) -->
    <template #trigger="{ attrs, toggle }">
      <span ref="trigger" class="inline-flex" @click="toggle">
        <slot :attrs="attrs">
          <WlIconButton v-bind="attrs" icon="i-lucide-calculator" aria-label="Пересчитать показание прибора" />
        </slot>
      </span>
    </template>
    <form class="space-y-3 text-base text-highlighted" @submit.prevent="use">
      <WlSegmented v-if="canRefract" v-model="mode" :options="MODES" size="sm" block aria-label="Прибор" />
      <WlField :id="readingId" v-slot="field" :label="mode === 'refractometer' ? 'Показание, Brix' : `Показание, ${plato ? '°P' : 'SG'}`">
        <WlInput :id="field.inputId" v-model="readingText" inputmode="decimal" placeholder="—" size="lg" class="num w-full" :aria-describedby="field.ariaDescribedby" />
      </WlField>
      <WlField v-if="mode === 'hydrometer'" v-slot="field" label="Температура пробы, °C">
        <WlInput :id="field.inputId" v-model="sampleText" inputmode="decimal" size="lg" class="num w-full" :aria-describedby="field.ariaDescribedby" />
      </WlField>
      <WlField v-else v-slot="field" label="Поправка на сусло (WCF)" hint="обычно 1,04">
        <WlInput :id="field.inputId" v-model="wcfText" inputmode="decimal" size="lg" class="num w-full" :aria-describedby="field.ariaDescribedby" />
      </WlField>
      <div class="num text-lg" :class="result == null ? 'text-dimmed' : 'text-highlighted'">
        = {{ result == null ? '—' : fmtGravity(result, prefs.gravityUnit) }}
      </div>
      <WlButton type="submit" variant="primary" size="lg" block :disabled="result == null">
        <template #icon><Icon name="i-lucide-check" class="size-5" /></template>
        Подставить
      </WlButton>
    </form>
  </WlPopover>
</template>
