<script setup lang="ts">
import { WlButton, WlCard, WlSwitch } from 'legato-ui'

const { enabled, toggle, play } = useSound()
</script>

<template>
  <WlCard>
    <template #title>
      <h2 class="text-xl font-semibold text-highlighted">Звук</h2>
      <p class="mt-1 font-sans text-sm font-normal text-muted">Подсказки, закладки и конец программы. Настраивается для каждого устройства отдельно.</p>
    </template>
    <div class="flex flex-wrap items-center justify-between gap-4">
      <WlSwitch :model-value="enabled" @update:model-value="toggle">Звуковые оповещения</WlSwitch>
      <div class="flex flex-wrap gap-2">
        <WlButton :disabled="!enabled" @click="play('alert')">
          <template #icon><Icon name="i-lucide-bell-ring" class="size-5" /></template>
          Подсказка
        </WlButton>
        <WlButton :disabled="!enabled" @click="play('addition')">
          <template #icon><Icon name="i-lucide-bell-ring" class="size-5" /></template>
          Закладка
        </WlButton>
        <WlButton :disabled="!enabled" @click="play('end')">
          <template #icon><Icon name="i-lucide-flag" class="size-5" /></template>
          Конец
        </WlButton>
      </div>
    </div>
  </WlCard>
</template>
