<script setup lang="ts">
import { fmtMinutes, SEP } from '@hoplab/core'
import { WlCard, WlProgress, WlTag } from 'legato-ui'

const brewery = useBreweryStore()

const stepLabel = computed(() => {
  const { snapshot: s, phase, steps } = brewery
  if (!s) return ''
  if (s.mode === 'manual' && (phase.running || phase.paused)) return 'Ручной режим'
  const cur = steps[phase.step - 1]
  return phase.inRecipe && cur ? `Шаг ${cur.index} из ${steps.length}${SEP}${cur.name}` : ''
})

const stats = computed(() => {
  const { snapshot: s, phase, remaining, eta, rate, programLeft } = brewery
  const t = s?.timer
  const active = phase.running || phase.paused

  const stepLeft = !t || t.minutes == null || !active
    ? { value: '—', hint: '' }
    : t.counting || phase.paused
      ? { value: fmtDuration(remaining), hint: '' }
      : { value: fmtMinutes(t.minutes), hint: 'начнётся у цели' }

  const toTarget = !phase.heating
    ? { value: '—', hint: '' }
    : eta == null
      ? { value: '…', hint: 'считаем скорость' }
      : { value: `≈ ${fmtMinutes(Math.max(1, Math.round(eta / 60)))}`, hint: rate ? `${fmtTemp(rate)} °C/мин` : '' }

  const program = programLeft == null
    ? { value: '—', hint: '' }
    : { value: fmtDuration(programLeft), hint: 'без учёта нагрева' }

  const e = brewery.snapshot?.energy
  const energy = !e || (!e.wh && !e.watts)
    ? { value: '—', hint: 'оценка' }
    // оценка — «≈» у числа: подпись «ТЭН ~2500 W · оценка» не влезала в ячейку
    : { value: `≈ ${fmtEnergy(e.wh)}`, hint: e.watts ? `ТЭН ~${e.watts} W` : 'оценка ±20–30 %' }

  return [
    { label: 'Осталось шага', ...stepLeft },
    { label: 'До цели', ...toTarget },
    { label: 'Вся программа', ...program },
    { label: 'Электричество', ...energy },
  ]
})
</script>

<template>
  <WlCard class="min-w-0" :pt="{ content: { class: 'sm:p-6' } }">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <WlTag :tone="toneOf(brewery.status.tone)" size="lg" class="text-sm">
        <template #icon><Icon :name="brewery.status.icon" class="size-5" :class="brewery.status.live && 'soft-pulse'" /></template>
        {{ brewery.status.label }}
      </WlTag>
      <span class="truncate text-sm font-medium text-muted">{{ stepLabel }}</span>
    </div>

    <div class="mt-5 flex flex-wrap items-end gap-x-6 gap-y-1">
      <div
        class="num text-[clamp(4.5rem,9vw,7.5rem)] font-semibold leading-[0.9] tracking-tight transition-opacity"
        :class="brewery.online ? 'text-highlighted' : 'text-dimmed opacity-50'"
      >
        {{ fmtTemp(brewery.snapshot?.temp) }}<span class="ml-1 align-top text-[0.32em] font-medium text-muted">°C</span>
      </div>
      <div v-if="brewery.snapshot && !brewery.online" class="pb-2 text-sm text-muted">последнее значение</div>
      <div v-else-if="brewery.snapshot?.stepTarget != null" class="num flex items-center gap-2 pb-2 text-2xl text-muted">
        <Icon name="i-lucide-arrow-right" class="size-6" />
        {{ fmtTemp(brewery.snapshot.stepTarget) }} °C
      </div>
    </div>

    <WlProgress
      v-if="brewery.progress != null"
      :value="Math.round(brewery.progress * 100)"
      :tone="brewery.phase.heating ? 'accent' : 'success'"
      aria-label="Ход шага"
      class="mt-6 max-w-none"
    />

    <div class="mt-6 grid grid-cols-2 gap-4 border-t border-default pt-5 sm:grid-cols-4">
      <!-- подпись в две строки не сдвигает значения соседей: строки ячеек — общей сеткой (subgrid) -->
      <div v-for="s in stats" :key="s.label" class="row-span-3 grid min-w-0 grid-rows-subgrid gap-0">
        <div class="self-end text-sm leading-tight font-medium text-muted">{{ s.label }}</div>
        <div class="num mt-1 truncate text-2xl font-semibold text-highlighted">{{ s.value }}</div>
        <div class="text-sm leading-tight text-muted">{{ s.hint }}&nbsp;</div>
      </div>
    </div>
  </WlCard>
</template>
