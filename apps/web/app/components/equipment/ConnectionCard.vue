<script setup lang="ts">
import { SEP } from '@hoplab/core'
import { WlCard, WlTag } from 'legato-ui'

const brewery = useBreweryStore()

const device = computed(() => brewery.snapshot?.settings)
const connection = computed(() => [
  {
    label: 'Сервис',
    badge: brewery.connected
      ? { tone: 'success' as const, icon: 'i-lucide-server', label: 'на связи' }
      : { tone: 'danger' as const, icon: 'i-lucide-circle-x', label: 'нет связи' },
  },
  {
    label: 'Пивоварня',
    badge: brewery.online
      ? { tone: 'success' as const, icon: 'i-lucide-wifi', label: 'в сети' }
      : { tone: 'warning' as const, icon: 'i-lucide-wifi-off', label: 'не в сети' },
  },
])
</script>

<template>
  <WlCard>
    <template #title>
      <h2 class="text-xl font-semibold text-highlighted">Подключение</h2>
    </template>
    <dl class="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-[12rem_1fr]">
      <template v-for="c in connection" :key="c.label">
        <dt class="text-base text-muted">{{ c.label }}</dt>
        <dd><WlTag :tone="c.badge.tone" :icon="c.badge.icon">{{ c.badge.label }}</WlTag></dd>
      </template>
      <dt class="text-base text-muted">Модель</dt>
      <dd class="text-base">
        <span class="font-medium text-highlighted">{{ device?.model ? `B${device.model}` : '—' }}</span>
        <span class="text-muted">{{ SEP }}заводская настройка, только просмотр</span>
      </dd>
      <dt class="text-base text-muted">Потолок мощности</dt>
      <dd class="num text-base font-medium text-highlighted">{{ fmtWatts(device?.maxWatts) }}</dd>
    </dl>
  </WlCard>
</template>
