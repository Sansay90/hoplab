<script setup lang="ts">
// Свернуть или развернуть боковое меню — в шапке страницы (#leading у PageNavbar). Только на компьютере:
// на телефоне меню выезжает по кнопке меню. Замена UDashboardSidebarCollapse.
import { WlIconButton } from 'legato-ui'

const shell = useAppShell()
</script>

<template>
  <WlIconButton
    :icon="shell.collapsed.value ? 'i-lucide-panel-left-open' : 'i-lucide-panel-left-close'"
    class="hidden nav:inline-flex"
    :aria-label="shell.collapsed.value ? 'Развернуть меню' : 'Свернуть меню'"
    @click="shell.toggleCollapsed()"
  />
</template>
