<script setup lang="ts">
// «Сварить»: новая партия по рецепту. На каком оборудовании (основное выбрано; нет ни одного — добавить тут же),
// что меняется в рецепте под его объём и эффективность — предпросмотр пересчёта, сервис посчитает так же, —
// мощность ТЭНа на паузах и кипячении (на подключённой пивоварне; как в прошлой партии на ней, иначе потолок модели)
// и день варки (по умолчанию сегодня). Сварили — страница партии: рецепт партии, журнал, брожение.
// На странице рецепта рецепт уже есть; из «Моих варок» — сначала выбрать.
import type { Recipe } from '~/types'
import { defaultHeat, defaultWatts, fmtGravity, fmtNumber, hopGrams, kettleWarnings, programOf, scaleFactors, scaleRecipe, SEP, totalKg, unitLabel, wattValues, waterVolumes } from '@hoplab/core'
import { WlAlert, WlButton, WlDialog, WlField, WlInput, WlRadioGroup, WlSelect, WlSpinner } from 'legato-ui'

const props = defineProps<{ recipeId?: string; recipe?: Recipe | null }>()
const open = defineModel<boolean>('open', { default: false })
const { $api } = useNuxtApp()
const { exec, pending } = useCommand()
const { exec: load, pending: loading } = useCommand()
const prefs = usePreferencesStore()
const { data: limits } = useLimits()

const today = () => localInput(Date.now() / 1000)
const day = ref(today())
const picked = ref<string | undefined>(props.recipeId)

// рецепты для выбора — свои и опубликованные; читаем, только когда окно открыли без рецепта
const { data: recipes, execute } = useApi('/api/recipes', { key: 'brew-recipes', default: () => [], immediate: false })
const items = computed(() => recipes.value.map(r => ({ label: r.name, value: r.id, description: styleLabel(r.style) })))
const loaded = ref<Recipe | null>(null)
const recipe = computed(() => props.recipe ?? loaded.value)
watch(picked, async (id) => {
  loaded.value = null
  if (!id || props.recipe) return
  const r = await load(() => $api('/api/recipes/{rid}', { path: { rid: id } }))
  if (picked.value === id) loaded.value = r ?? null     // пока грузился, выбрали другой — этот не показывать
})

// оборудование: основное выбрано; добавить можно, не уходя из окна
const { systems: equipment, data: main, refresh: refreshEquipment } = useEquipment()   // варят на варочной системе
const equipmentId = ref<string | undefined>()
const adding = ref(false)
const equipmentItems = computed(() => equipment.value.map(e => ({
  value: e.id,
  label: e.main ? `${e.name}${SEP}основная` : e.name,
  description: `${e.volume != null ? fmtNumber(e.volume, 1, ' л') : 'объём не задан'}${SEP}${fmtNumber(e.efficiency, 0, ' %')}`,
})))
const chosen = computed(() => equipment.value.find(e => e.id === equipmentId.value) ?? null)
async function added(e: { id: string }) {
  await refreshEquipment()
  equipmentId.value = e.id
}

watch(open, (on) => {
  if (!on) return
  day.value = today()
  picked.value = props.recipeId
  equipmentId.value = main.value?.id
  if (!props.recipeId && !recipes.value.length) execute()
})
watch(main, (m) => { equipmentId.value ??= m?.id })

// предпросмотр: что станет с рецептом на этом оборудовании
const scaled = computed(() => (recipe.value && chosen.value ? scaleRecipe(recipe.value, chosen.value) : null))
const factors = computed(() => (recipe.value && chosen.value ? scaleFactors(recipe.value, chosen.value) : null))
const unchanged = computed(() => !!factors.value && factors.value.kv === 1 && factors.value.kg === 1)
const warnings = computed(() => (scaled.value && chosen.value ? kettleWarnings(scaled.value, chosen.value) : []))

// мощность ТЭНа — у партии на пивоварне, которой управляет сайт, когда её потолок известен (модель сообщил агент);
// у рецепта её нет
const powered = computed(() => !!chosen.value?.connected && limits.value?.maxWatts != null)
const program = computed(() => (scaled.value && powered.value ? programOf(scaled.value, limits.value?.boilTemp) : []))
const wattList = computed(() => wattValues(limits.value ?? null))
const wattItems = computed(() => wattOptions(limits.value ?? null))
const watts = ref<number[]>([])
// нагрев до первой паузы своей мощностью — отдельный шаг программы перед ней: если для него есть место
const heatRoom = computed(() => !!limits.value && !!program.value[0] && !program.value[0].boil && program.value.length < limits.value.maxSteps)
const heat = ref<number | null>(null)
watch([program, () => chosen.value?.watts, wattList], () => {
  watts.value = scaled.value && program.value.length ? defaultWatts(scaled.value, chosen.value?.watts, wattList.value) : []
  heat.value = heatRoom.value ? defaultHeat(chosen.value?.watts, wattList.value) : null
}, { immediate: true })
const packs = (r: Recipe) => (r.yeasts ?? []).filter(y => y.amount != null)
  .map(y => `${fmtNumber(y.amount, 1)} ${unitLabel(y.unit)}`).join(' + ')
const rows = computed(() => {
  const r = recipe.value
  const s = scaled.value
  if (!r || !s || !chosen.value) return []
  const v = waterVolumes(s, chosen.value.evaporation)
  const row = (label: string, from: string, to: string) => ({ label, from: from === to ? null : from, to })
  return [
    totalKg(r.fermentables ?? []) > 0 && row('Засыпь', fmtNumber(totalKg(r.fermentables ?? []), 2, ' кг'), fmtNumber(totalKg(s.fermentables ?? []), 2, ' кг')),
    hopGrams(r) > 0 && row('Хмель', fmtNumber(hopGrams(r), 0, ' г'), fmtNumber(hopGrams(s), 0, ' г')),
    packs(r) && row('Дрожжи', packs(r), packs(s)),
    v.mash != null && v.sparge != null && row('Вода', '', `затор ${fmtNumber(v.mash, 1, ' л')}${SEP}промывка ${fmtNumber(v.sparge, 1, ' л')}`),
  ].filter(Boolean) as { label: string; from: string | null; to: string }[]
})
const figures = computed(() => {
  const t = scaled.value?.targets
  if (!t?.og) return null
  return [
    `OG ${fmtGravity(t.og, prefs.gravityUnit)}`,
    t.ibu != null && `${Math.round(t.ibu)} IBU`,
    t.ebc != null && `${Math.round(t.ebc)} EBC`,
    t.abv != null && fmtAbv(t.abv),
  ].filter(Boolean).join(SEP)
})

async function create() {
  if (!picked.value) return
  // сегодня — время записи; другой день — его полдень по местному времени
  const startedAt = day.value === today() ? undefined : new Date(`${day.value}T12:00`).getTime() / 1000
  const body = {
    recipeId: picked.value!, startedAt, equipmentId: equipmentId.value,
    watts: watts.value.length ? watts.value : undefined, heatWatts: watts.value.length ? heat.value ?? undefined : undefined,
  }
  const brew = await exec(() => $api('/api/brews', { method: 'POST', body }))
  if (!brew) return
  // подключённая пивоварня: программа партии — сразу в неё; не вышло (не в сети, программа идёт) — со страницы партии
  if (chosen.value?.connected && startedAt === undefined) {
    await exec(() => $api('/api/brews/{bid}/upload', { method: 'POST', path: { bid: brew.id } }), 'Программа партии в пивоварне')
  }
  open.value = false
  await navigateTo(`/brews/${brew.id}`)
}
</script>

<template>
  <WlDialog v-model:visible="open" header="Сварить" width="40rem" fullscreen="mobile">
    <p class="mb-5 text-base text-muted">{{ recipe ? `По рецепту «${recipe.name}»` : 'По своему рецепту или из каталога' }}</p>
    <form id="brew-start" class="space-y-5" @submit.prevent="create">
      <WlField v-if="!recipeId" v-slot="field" label="Рецепт">
        <WlSelect
          :id="field.inputId"
          v-model="picked"
          :aria-labelledby="field.labelId"
          :options="items"
          option-label="label"
          option-value="value"
          filter
          placeholder="Выберите рецепт"
          size="lg"
          class="w-full"
        >
          <template #option="{ option }">
            <span class="flex min-w-0 flex-col">
              <span class="truncate">{{ option.label }}</span>
              <span class="truncate text-sm text-muted">{{ option.description }}</span>
            </span>
          </template>
        </WlSelect>
      </WlField>

      <WlField label="На чём варите">
        <WlRadioGroup v-if="equipmentItems.length" v-model="equipmentId" :options="equipmentItems" option-label="label" option-value="value" aria-label="На чём варите">
          <template #option="{ option }">
            <span class="flex flex-col">
              <span class="text-base font-medium text-highlighted">{{ option.label }}</span>
              <span class="num text-sm text-muted">{{ option.description }}</span>
            </span>
          </template>
        </WlRadioGroup>
        <p v-else class="rounded-lg bg-elevated px-4 py-3 text-base text-muted">
          Нет ни одной варочной системы. Добавьте кастрюлю, котёл или пивоварню — рецепт пересчитается под её объём и эффективность.
        </p>
        <WlButton variant="ghost" size="lg" class="mt-1" @click="adding = true">
          <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
          Добавить варочную систему
        </WlButton>
      </WlField>

      <div v-if="loading" class="flex items-center gap-2 text-base text-muted">
        <WlSpinner size="sm" />Читаю рецепт…
      </div>
      <div v-else-if="scaled && chosen && recipe" class="space-y-3 rounded-lg bg-elevated px-4 py-3">
        <div class="text-base font-medium text-highlighted">
          <template v-if="unchanged">Как в рецепте: {{ batchLine(scaled) }}</template>
          <template v-else>Под «{{ chosen.name }}»: {{ batchLine(scaled) }} <span class="font-normal text-muted">— в рецепте {{ batchLine(recipe) }}</span></template>
        </div>
        <dl v-if="rows.length" class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-base">
          <template v-for="r in rows" :key="r.label">
            <dt class="text-muted">{{ r.label }}</dt>
            <dd class="num text-highlighted">
              <template v-if="r.from"><span class="text-dimmed line-through">{{ r.from }}</span> → </template>{{ r.to }}
            </dd>
          </template>
        </dl>
        <div v-if="figures" class="num text-base text-muted">{{ figures }}</div>
        <WlAlert v-for="w in warnings" :key="w" tone="warning">{{ w }}</WlAlert>
      </div>

      <WlField v-if="program.length && watts.length === program.length" label="Мощность ТЭНа">
        <div class="space-y-2">
          <div v-if="heat != null" class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span class="min-w-0 flex-1 text-base text-highlighted">Нагрев</span>
            <span class="num text-base text-muted">до {{ fmtNumber(program[0]!.temp, 1) }} °C</span>
            <WlSelect v-model="heat" :options="wattItems" option-label="label" option-value="value" size="lg" class="w-36" aria-label="Мощность: нагрев" />
          </div>
          <div v-for="(s, i) in program" :key="i" class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span class="min-w-0 flex-1 text-base text-highlighted">{{ s.name }}</span>
            <span class="num text-base text-muted">{{ s.boil ? 'кипение' : `${fmtNumber(s.temp, 1)} °C` }}{{ SEP }}{{ s.minutes }} мин</span>
            <WlSelect v-model="watts[i]" :options="wattItems" option-label="label" option-value="value" size="lg" class="w-36" :aria-label="`Мощность: ${s.name}`" />
          </div>
        </div>
      </WlField>

      <WlField v-slot="field" label="День варки">
        <WlInput :id="field.inputId" v-model="day" type="date" :max="today()" size="lg" class="w-56" :aria-describedby="field.ariaDescribedby" />
      </WlField>
    </form>
    <EquipmentModal v-model:open="adding" systems-only @saved="added" />

    <template #footer>
      <WlButton variant="ghost" size="lg" @click="open = false">Отмена</WlButton>
      <WlButton type="submit" form="brew-start" variant="primary" size="lg" :loading="pending" :disabled="!picked || loading">
        <template #icon><Icon name="i-lucide-flame" class="size-5" /></template>
        Сварить
      </WlButton>
    </template>
  </WlDialog>
</template>
