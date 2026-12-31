<script setup lang="ts">
// Раздел рецепта (просмотр и редактор): заголовок с иконкой, итог справа, кнопки добавления (#actions).
import { WlCard } from 'legato-ui'

defineProps<{ title: string; icon: string; summary?: string }>()
</script>

<template>
  <WlCard>
    <template #title>
      <div class="flex min-h-9 items-center gap-3">
        <Icon :name="icon" class="size-5.5 shrink-0 text-muted" />
        <h2 class="min-w-0 flex-1 text-xl font-semibold text-highlighted">{{ title }}</h2>
        <span v-if="summary" class="num hidden text-base text-muted sm:inline">{{ summary }}</span>
        <slot name="actions" />
      </div>
    </template>
    <slot />
  </WlCard>
</template>
