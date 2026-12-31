<script setup lang="ts">
// Шапка страницы: слева — кнопка меню на телефоне, leading (назад, свернуть меню), заголовок, trailing;
// по центру — default (на широком экране); справа — right. Замена UDashboardNavbar с теми же слотами;
// left заменяет всю левую часть, toggle — кнопку меню (toggle: false — без неё).
import { WlIconButton } from 'legato-ui'

withDefaults(defineProps<{ title?: string; toggle?: boolean }>(), { toggle: true })
const shell = useAppShell()
</script>

<template>
  <header class="flex h-16 shrink-0 items-center justify-between gap-1.5 border-b border-default px-4 sm:px-6">
    <div class="flex min-w-0 items-center gap-1.5">
      <slot name="left">
        <slot name="toggle" :toggle="shell.toggleMobile">
          <WlIconButton v-if="toggle" icon="i-lucide-menu" class="nav:hidden" aria-label="Открыть меню" @click="shell.toggleMobile()" />
        </slot>
        <slot name="leading" />
        <slot name="title">
          <h1 v-if="title" class="truncate font-display text-xl font-semibold text-highlighted">{{ title }}</h1>
        </slot>
        <slot name="trailing" />
      </slot>
    </div>
    <div v-if="$slots.default" class="hidden min-w-0 lg:flex">
      <slot />
    </div>
    <div class="flex shrink-0 items-center justify-end gap-1.5">
      <slot name="right" />
    </div>
  </header>
</template>
