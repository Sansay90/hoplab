<script setup lang="ts">
import type { EntryKind } from '@hoplab/core'
import type { WlMenuItem } from 'legato-ui'
import { brewDay, fmtGravity, fmtNumber, hopGrams, lastMeasures, plural, SEP, totalKg, waterVolumes } from '@hoplab/core'
import { WlButton, WlCard, WlDivider, WlEmpty, WlIconButton, WlLink, WlMenu, WlSkeleton, WlTag } from 'legato-ui'
// Партия — одна страница варки для кастрюли и пивоварни: «Сейчас» (текущий шаг, таймер; на подключённой пивоварне —
// её живое состояние), таймлайн варочного дня из рецепта партии с замерами на своих шагах, итог против плана,
// брожение по плану, журнал, температура с пивоварни, рецепт партии. Изменилась на сервисе (пивоварня сменила
// шаг, закончила программу) или вернулись на вкладку — страница освежается сама. День и оборудование задаются один
// раз, в «Сварить»: рецепт партии посчитан под них. «Партия вылита» — партия остаётся с меткой, напоминания
// прекращаются; «Удалить» — любую, кроме идущей на пивоварне.

definePageMeta({ auth: 'user', title: 'Варка' })

const route = useRoute()
const id = computed(() => String(route.params.id))
const { $api } = useNuxtApp()
const confirm = useConfirm()
const { exec } = useCommand()
const prefs = usePreferencesStore()
const { data: brew, status, error, refresh } = useApi('/api/brews/{bid}', { path: { bid: id }, key: () => `brew:${id.value}` })
const missing = computed(() => errorStatus(error.value) === 404)
const showError = useErrorToast()
watch(error, e => e && !missing.value && showError(e))                  // не найдена — об этом говорит страница

const { data: readings, refresh: refreshReadings } = useApi('/api/brews/{bid}/readings', {
  path: { bid: id }, key: () => `readings:${id.value}`, default: () => [],
})
const changed = useBrewChanged()
watch(changed, (c) => {
  if (c?.id !== id.value) return
  refresh()
  refreshReadings()
})
// вернулись на вкладку (телефон спал, переключались) — пока её не было видно, на сервисе могло измениться что угодно
const visibility = useDocumentVisibility()
watch(visibility, (v) => {
  if (v !== 'visible') return
  refresh()
  refreshReadings()
})
// варочный день закончился здесь (дрожжи, «закончить») — «Варка» в меню больше не ведёт сюда
const { refresh: refreshCurrent } = useCurrentBrew()
watch(() => brew.value?.phase, (p, was) => { if (was && p !== was) refreshCurrent() })

const { list: equipment } = useEquipment()
const brewery = useBreweryStore()
// минуты хватает всему, кроме таймера шага — его секунды считает «Сейчас»
const now = useNow({ interval: 60_000 })
const t = computed(() => now.value.getTime() / 1000)
watch(now, () => { if (view.value?.active && connected.value) refreshReadings() })
const stage = computed(() => brew.value && batchStatus(brew.value, t.value))
const date = computed(() => brew.value
  && new Date(brew.value.startedAt * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' }))
const eq = computed(() => equipment.value.find(e => e.id === brew.value?.equipment?.id))
const connected = computed(() => !!eq.value?.connected)
const view = computed(() => brew.value && brewDay(brew.value, brewery.snapshot, brewery.phase, prefs.gravityUnit))

// цифры партии — из рецепта партии
const snapshot = computed(() => brew.value?.snapshot ?? null)
const figures = computed(() => {
  const s = snapshot.value
  if (!s) return []
  const tg = s.targets
  return [
    s.batch?.volume != null && { label: 'партия', value: fmtNumber(s.batch.volume, 1, ' л') },
    tg?.og != null && { label: 'OG по плану', value: fmtGravity(tg.og, prefs.gravityUnit) },
    tg?.ibu != null && { label: 'горечь', value: `${Math.round(tg.ibu)} IBU` },
    tg?.abv != null && { label: 'крепость', value: fmtAbv(tg.abv) },
  ].filter(Boolean) as { label: string; value: string }[]
})

// этап брожения, сухое охмеление, розлив — записи в журнал прямо с таймлайна. Запись и обновление партии — одним
// заходом: второй тап, пока партия не обновилась, ничего не пишет
const recording = ref(false)
async function once(fn: () => Promise<unknown>) {
  if (recording.value) return
  recording.value = true
  try {
    await fn()
  } finally {
    recording.value = false
  }
}
function advanceStage(index: number) {
  return once(async () => {
    if (await exec(() => $api('/api/brews/{bid}/entries', { method: 'POST', path: { bid: id.value }, body: { kind: 'stage', value: index } }))) await refresh()
  })
}
function entry(kind: 'dry_hop' | 'package', text?: string) {
  return once(() => record(kind, text))
}
async function record(kind: 'dry_hop' | 'package', text?: string) {
  // розлив без конечной плотности — крепость не посчитать; спросить
  if (kind === 'package' && brew.value && !lastMeasures(brew.value.entries).get('fg') && !await confirm({
    title: 'Конечная плотность не записана',
    description: 'Без FG не посчитать крепость. Запишите её в «Брожении» или разливайте без записи.',
    confirmLabel: 'Разлито без записи',
    confirmIcon: 'i-lucide-beer',
  })) return
  // у сухого охмеления — состав закладки: по нему таймлайн отмечает именно её
  if (await exec(() => $api('/api/brews/{bid}/entries', { method: 'POST', path: { bid: id.value }, body: { kind, text } }))) await refresh()
}

// партия вылита — окно с причиной (BrewDumpModal); идущую программу пивоварни сначала надо закончить
const dumping = ref(false)
const running = computed(() => brew.value?.status === 'running' && !brew.value.manual)

// замер со шага — форма журнала с нужным видом
const preset = ref<{ kind: EntryKind } | null>(null)
function measure(kind: EntryKind) {
  preset.value = { kind }
  nextTick(() => document.getElementById('journal')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}

// рецепт партии: сколько и чего — под объём и эффективность на момент варки; вода — по испарению оборудования
const recipeOpen = ref(false)
const batchLabel = computed(() => {
  const s = snapshot.value
  if (!s) return ''
  const kg = totalKg(s.fermentables ?? [])
  const g = hopGrams(s)
  return [batchLine(s), kg > 0 && `засыпь ${fmtNumber(kg, 2, ' кг')}`, g > 0 && `хмель ${fmtNumber(g, 0, ' г')}`].filter(Boolean).join(SEP)
})
const volumes = computed(() => (snapshot.value ? waterVolumes(snapshot.value, snapshot.value.batch?.evaporation ?? eq.value?.evaporation) : null))

async function finish() {
  const ok = await confirm({
    title: 'Закончить варочный день?',
    description: 'Партия перейдёт к брожению. Запись «задача дрожжей» заканчивает его сама.',
    confirmLabel: 'Закончить',
    confirmIcon: 'i-lucide-check',
  })
  if (ok && await exec(() => $api('/api/brews/{bid}/finish', { method: 'POST', path: { bid: id.value } }))) await refresh()
}

async function remove() {
  if (!await confirm({
    title: 'Удалить варку?',
    description: 'Вместе с журналом. Вернуть её будет нельзя.',
    confirmLabel: 'Удалить',
    confirmIcon: 'i-lucide-trash-2',
    color: 'error',
  })) return
  // удаление варки пивоварню не трогает: если она включена для этой варки — спросить, выключить ли её
  const powered = connected.value && !!brewery.snapshot?.online && !!brewery.snapshot.power
  if (!await exec(() => $api('/api/brews/{bid}', { method: 'DELETE', path: { bid: id.value } }))) return
  if (powered && await confirm({
    title: 'Выключить пивоварню?',
    description: 'Варка удалена, а пивоварня ещё включена.',
    items: brewery.snapshot?.pump ? [{ icon: 'i-lucide-waves', text: 'насос работает', tone: 'text-warning' }] : [],
    confirmLabel: 'Выключить',
    confirmIcon: 'i-lucide-power',
  })) await exec(() => brewery.setPower(false), 'Пивоварня выключена')
  await navigateTo('/brews')
}

const menu = computed<WlMenuItem[]>(() => [
  // пока идёт программа пивоварни, день ведёт она
  ...(brew.value?.phase === 'brewday' && !running.value ? [{ key: 'finish', label: 'Закончить варочный день', icon: 'i-lucide-check', command: finish }] : []),
  ...(brew.value?.phase !== 'dumped' ? [{ key: 'dump', label: 'Партия вылита', icon: 'i-lucide-circle-x', disabled: running.value, command: () => { dumping.value = true } }] : []),
  { key: 'remove', label: 'Удалить варку', icon: 'i-lucide-trash-2', danger: true, disabled: running.value, command: remove },
])
</script>

<template>
  <PagePanel id="brew">
    <template #header>
      <PageNavbar :title="brew?.name ?? 'Варка'">
        <template #leading>
          <WlIconButton icon="i-lucide-arrow-left" to="/brews" aria-label="Мои варки" />
        </template>
        <template #right>
          <WlTag v-if="connected" :tone="toneOf(brewery.status.tone)" class="hidden sm:inline-flex">{{ brewery.status.label }}</WlTag>
          <WlMenu v-if="brew" popup :items="menu" placement="bottom" align="end" aria-label="Ещё">
            <template #trigger="{ toggle, attrs }">
              <WlIconButton v-bind="attrs" icon="i-lucide-ellipsis-vertical" aria-label="Ещё" @click="toggle" />
            </template>
          </WlMenu>
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div v-if="brew && view" class="mx-auto w-full max-w-6xl space-y-4 sm:space-y-6">
        <WlCard>
          <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
            <div class="min-w-0 sm:flex-1">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <NuxtLink v-if="brew.recipeId" :to="`/recipes/${brew.recipeId}`" class="text-2xl font-semibold text-highlighted hover:underline">{{ brew.name }}</NuxtLink>
                <span v-else class="text-2xl font-semibold text-highlighted">{{ brew.name }}</span>
                <WlTag :icon="connected ? 'i-lucide-plug' : 'i-lucide-cooking-pot'">{{ equipmentLabel(brew) }}</WlTag>
                <WlTag v-if="stage" :tone="toneOf(stage.color)">{{ stage.label }}</WlTag>
              </div>
              <div class="mt-1 text-base text-muted first-letter:uppercase">{{ date }}</div>
            </div>
            <dl v-if="figures.length" class="flex flex-wrap gap-x-6 gap-y-2 sm:justify-end">
              <div v-for="f in figures" :key="f.label">
                <dd class="num text-2xl font-semibold text-highlighted">{{ f.value }}</dd>
                <dt class="text-sm text-muted">{{ f.label }}</dt>
              </div>
            </dl>
          </div>
          <BrewPlanFact :brew="brew" class="mt-5" />
        </WlCard>

        <!-- рецепт партии — свёрнут: сколько чего взвесить, один раз -->
        <div v-if="snapshot">
          <WlButton
            size="lg"
            block
            class="justify-start"
            :aria-expanded="recipeOpen"
            aria-controls="batch-recipe"
            :pt="{ label: { class: 'flex min-w-0 flex-1 items-center gap-2 text-left' } }"
            @click="recipeOpen = !recipeOpen"
          >
            <template #icon><Icon name="i-lucide-scroll-text" class="size-5" /></template>
            <span class="min-w-0 flex-1 truncate">Рецепт партии{{ SEP }}{{ batchLabel }}</span>
            <Icon :name="recipeOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-5 shrink-0" />
          </WlButton>
          <div v-if="recipeOpen" id="batch-recipe" class="mt-4 space-y-4">
            <p class="text-sm text-muted">
              Под объём и эффективность оборудования на день варки; правки оригинала сюда не попадают.
              <WlLink v-if="brew.recipeId" :to="`/recipes/${brew.recipeId}`">Открыть оригинал</WlLink>
            </p>
            <RecipeWaterSummary v-if="snapshot.water && volumes && (snapshot.water.ratio || snapshot.water.additions?.length)" :water="snapshot.water" :volumes="volumes" />
            <RecipeViewFermentables v-if="snapshot.fermentables?.length" :items="snapshot.fermentables" />
            <RecipeViewHops v-if="snapshot.hops?.length" :items="snapshot.hops" />
            <RecipeViewYeasts v-if="snapshot.yeasts?.length" :items="snapshot.yeasts" />
            <RecipeViewMiscs v-if="snapshot.miscs?.length" :items="snapshot.miscs" />
            <RecipeViewProgram :recipe="snapshot" />
          </div>
        </div>

        <BrewDayNowCard v-if="view.active && view.steps.length" :brew="brew" :view="view" :connected="connected" :controlled="!!eq?.controlled" @changed="refresh()" />

        <div class="grid gap-4 sm:gap-6 xl:grid-cols-[minmax(0,1fr)_24rem] xl:items-start">
          <div class="min-w-0 space-y-4 sm:space-y-6">
            <WlCard v-if="view.steps.length">
              <template #title>
                <div class="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 class="text-xl font-semibold text-highlighted">Варка</h2>
                  <span class="num text-sm text-muted">{{ view.steps.length }} {{ plural(view.steps.length, 'шаг', 'шага', 'шагов') }}</span>
                </div>
              </template>
              <BrewDayTimeline :brew="brew" :view="view" :now="t" @measure="measure" @stage="advanceStage" @entry="entry" />
            </WlCard>
            <!-- ход брожения и график — когда оно началось; до дрожжей всё есть в таймлайне; вылили в варочный день — брожения нет -->
            <BrewFermentCard v-if="!view.active && !(brew.phase === 'dumped' && brew.fermentStart == null)" :brew="brew" @changed="refresh()" @stage="advanceStage" />
            <BrewTempChart v-if="readings.length > 1" :points="readings" />
          </div>

          <div class="min-w-0 space-y-4 sm:space-y-6">
            <WlCard id="journal" class="scroll-mt-4">
              <template #title>
                <h2 class="text-xl font-semibold text-highlighted">Журнал</h2>
              </template>
              <BrewLogEntryForm :brew-id="id" :preset="preset" @saved="refresh()" />
              <WlDivider class="my-5" />
              <BrewLogTimeline :brew-id="id" :entries="brew.entries" :events="brew.events" @changed="refresh()" />
            </WlCard>

            <template v-if="connected">
              <BrewAdditionsCard v-if="view.byBrewery" />
              <BrewControlsCard />
            </template>
          </div>
        </div>
        <BrewDumpModal v-model:open="dumping" :brew-id="brew.id" @done="refresh()" />
      </div>
      <WlEmpty
        v-else-if="missing"
        icon="i-lucide-search-x"
        title="Варка не найдена"
        description="Её удалили или это чужая варка."
      >
        <template #action>
          <WlButton size="lg" to="/brews">
            <template #icon><Icon name="i-lucide-arrow-left" class="size-5" /></template>
            Мои варки
          </WlButton>
        </template>
      </WlEmpty>
      <div v-else-if="status === 'pending'" class="mx-auto w-full max-w-6xl space-y-6">
        <WlSkeleton height="12rem" />
        <WlSkeleton height="20rem" />
      </div>
    </template>
  </PagePanel>
</template>
