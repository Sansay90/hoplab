<script setup lang="ts">
// Вода: гидромодуль, соли и кислоты, профиль ионов. Литры заторной и промывочной воды считаются (water.ts в @hoplab/core).
// Исходная вода по умолчанию — осмос (нули).
import type { WlMenuItem } from 'legato-ui'
import type { WaterAgent } from '~/types'
import type { WaterAgentMeta, WaterDraft, WaterVolumes } from '@hoplab/core'
import { additionEffect, chlorideSulfate, ION_LABELS, IONS, newWaterAddition, SEP, WATER_AGENTS, waterProfiles } from '@hoplab/core'
import { WlButton, WlField, WlIconButton, WlInput, WlMenu, WlSelect } from 'legato-ui'

const water = defineModel<WaterDraft>({ required: true })
// evaporation — из профиля оборудования, undefined — профиль ещё не загружен
const props = defineProps<{ volumes: WaterVolumes; evaporation?: number; boilMinutes: number }>()

const AGENTS = (Object.entries(WATER_AGENTS) as [WaterAgent, WaterAgentMeta][])
  .map(([value, a]) => ({ value, label: a.formula ? `${a.label}${SEP}${a.formula}` : a.label, description: a.note }))
const TARGETS = [{ label: 'Затор', value: 'mash' }, { label: 'Промывка', value: 'sparge' }]
const GRID = '@min-[34rem]:grid @min-[34rem]:grid-cols-[12rem_minmax(0,1fr)_5rem_7rem_2.25rem]'

const addItems: WlMenuItem[] = AGENTS.map(a => ({ key: a.value, label: a.label, command: () => water.value.additions.push(newWaterAddition(a.value)) }))

const summary = computed(() => {
  const { mash, sparge } = props.volumes
  if (mash == null) return undefined
  return sparge == null ? `затор ${fmtL(mash)}` : `затор ${fmtL(mash)}${SEP}промывка ${fmtL(sparge)}`
})
const fmtL = (l: number) => `${l.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} л`
const fmtNum = (v: number) => v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })

const profiles = computed(() => waterProfiles(water.value, props.volumes))
const rows = computed(() => [
  { label: 'Затор', ions: profiles.value.mash },
  { label: 'Промывка', ions: profiles.value.sparge },
  { label: 'Всего', ions: profiles.value.total },
].filter(r => r.ions))

const sourceOpen = ref(IONS.some(ion => water.value.source[ion]))
const sourceZero = computed(() => IONS.every(ion => !water.value.source[ion]))

const fmtPpm = (v: number) => Math.round(v).toString()
const fmtRatio = (v: number | null) => (v == null ? '—' : v.toLocaleString('ru-RU', { maximumFractionDigits: 2 }))
</script>

<template>
  <RecipeSection title="Вода" icon="i-lucide-droplets" :summary="summary">
    <template #actions>
      <WlMenu popup :items="addItems" placement="bottom" align="end" aria-label="Соль или кислота">
        <template #trigger="{ toggle, attrs }">
          <WlButton v-bind="attrs" class="font-sans" @click="toggle">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Соль или кислота
            <Icon name="i-lucide-chevron-down" class="size-4" />
          </WlButton>
        </template>
      </WlMenu>
    </template>

    <div class="@container">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 @min-[46rem]:grid-cols-4">
        <WlField v-slot="field" label="Гидромодуль">
          <AppNumberInput :id="field.inputId" v-model="water.ratio" :min="0" :step="0.1" :digits="2" unit="л/кг" placeholder="—" class="w-full" :aria-describedby="field.ariaDescribedby" />
        </WlField>
        <WlField label="pH затора">
          <template #label>
            <span class="flex justify-between gap-2">pH затора <span class="font-normal text-muted">цель</span></span>
          </template>
          <template #default="field">
            <AppNumberInput :id="field.inputId" v-model="water.ph" :min="4" :max="7" :step="0.05" :digits="2" placeholder="5,2–5,4" class="w-full" :aria-describedby="field.ariaDescribedby" />
          </template>
        </WlField>
        <WlField label="Заторная вода">
          <div class="num flex h-11 items-center" :class="volumes.mash == null ? 'text-dimmed' : 'text-highlighted'">
            {{ volumes.mash == null ? 'гидромодуль × засыпь' : fmtL(volumes.mash) }}
          </div>
        </WlField>
        <WlField label="Промывочная вода">
          <div class="num flex h-11 items-center" :class="volumes.sparge == null ? 'text-dimmed' : 'text-highlighted'">
            {{ volumes.sparge != null ? fmtL(volumes.sparge) : volumes.mash == null ? 'по засыпи' : 'нужен объём после кипячения' }}
          </div>
        </WlField>
      </div>
    </div>

    <p v-if="volumes.excess" class="num mt-3 text-sm text-warning">
      Заторной воды больше, чем нужно на всю варку ({{ fmtL(volumes.total!) }}): промывки не будет, а перед кипячением выйдет больше {{ fmtL(volumes.preBoil!) }}.
    </p>
    <p v-else-if="volumes.total != null" class="num mt-3 flex flex-wrap items-center gap-x-1 text-sm text-muted">
      <span>Всего {{ fmtL(volumes.total) }}: {{ fmtL(volumes.preBoil!) }} перед кипячением и ~{{ fmtL(volumes.absorbed) }} останется в дробине.</span>
      <span>Испарение</span>
      <NuxtLink to="/equipment" class="text-muted underline decoration-dotted underline-offset-2 hover:text-highlighted">{{ fmtNum(evaporation ?? 0) }} л/ч</NuxtLink>
      <span>× {{ boilMinutes }} мин.</span>
    </p>

    <div v-if="water.additions.length" class="mt-5 space-y-2 @container">
      <div class="hidden items-center gap-1.5 px-0.5 text-sm text-dimmed" :class="GRID">
        <span>Соль или кислота</span><span /><span class="text-center">Сколько</span><span>Куда</span><span />
      </div>
      <div v-for="(a, i) in water.additions" :key="i" class="flex flex-wrap items-center gap-1.5" :class="GRID">
        <WlSelect v-model="a.agent" :options="AGENTS" option-label="label" option-value="value" size="sm" class="w-full @min-[34rem]:w-auto" aria-label="Соль или кислота">
          <template #option="{ option }">
            <span class="flex flex-col">
              <span>{{ option.label }}</span>
              <span v-if="option.description" class="text-sm text-muted">{{ option.description }}</span>
            </span>
          </template>
        </WlSelect>
        <WlInput v-if="a.agent === 'other'" v-model="a.name" placeholder="Название" size="sm" class="min-w-32 flex-1 @min-[34rem]:min-w-0" aria-label="Название" />
        <span v-else class="num w-full min-w-0 truncate text-sm text-muted @min-[34rem]:w-auto">{{ additionEffect(water, volumes, i) ?? WATER_AGENTS[a.agent].note ?? '' }}</span>
        <AppNumberInput
          v-model="a.amount"
          :controls="false"
          size="sm"
          :min="0"
          :step="0.1"
          :digits="2"
          :unit="WATER_AGENTS[a.agent].unit === 'ml' ? 'мл' : 'г'"
          placeholder="—"
          class="w-22 @min-[34rem]:w-auto"
          aria-label="Количество"
        />
        <div class="flex min-w-0 flex-1 items-center gap-1.5 @min-[34rem]:contents">
          <WlSelect v-model="a.target" :options="TARGETS" option-label="label" option-value="value" size="sm" class="min-w-0 flex-1" aria-label="Куда" />
          <WlIconButton icon="i-lucide-x" size="sm" aria-label="Убрать" @click="water.additions.splice(i, 1)" />
        </div>
      </div>
    </div>
    <RecipeEditorEmpty v-else text="Соли и кислоты для заторной и промывочной воды." class="mt-5" />

    <div class="mt-5 rounded-lg bg-elevated/50 p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm font-medium uppercase tracking-wider text-dimmed">Профиль воды, мг/л</span>
        <WlButton variant="link" icon-position="end" :aria-expanded="sourceOpen" @click="sourceOpen = !sourceOpen">
          <template #icon><Icon :name="sourceOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-5" /></template>
          {{ sourceZero ? 'Исходная вода: осмос' : 'Исходная вода задана' }}
        </WlButton>
      </div>

      <div v-if="sourceOpen" class="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
        <WlField v-for="ion in IONS" :key="ion" v-slot="field" :label="ION_LABELS[ion]">
          <AppNumberInput :id="field.inputId" v-model="water.source[ion]" :controls="false" size="sm" required :min="0" :step="1" :digits="1" class="w-full" :aria-describedby="field.ariaDescribedby" />
        </WlField>
      </div>

      <table v-if="rows.length" class="num mt-3 w-full text-sm">
        <thead>
          <tr class="text-sm text-dimmed">
            <th class="pb-1 text-left font-normal" />
            <th v-for="ion in IONS" :key="ion" class="pb-1 text-right font-normal">{{ ION_LABELS[ion] }}</th>
            <th class="pb-1 text-right font-normal">Cl : SO₄</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.label">
            <td class="py-0.5 text-muted">{{ r.label }}</td>
            <td v-for="ion in IONS" :key="ion" class="py-0.5 text-right text-highlighted">{{ fmtPpm(r.ions![ion]) }}</td>
            <td class="py-0.5 text-right text-highlighted">{{ fmtRatio(chlorideSulfate(r.ions)) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else class="mt-2 text-sm text-muted">Укажите гидромодуль и засыпь — посчитаем профиль.</p>
    </div>
  </RecipeSection>
</template>
