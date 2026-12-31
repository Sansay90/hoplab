<script setup lang="ts">
// Каркас приложения на Legato: боковое меню (AppSidebar) и страница (PagePanel внутри слота) во всю высоту окна;
// прокручивается тело страницы, а не окно. Замена UDashboardGroup — docs/design/legato-migration.md.
//
// Пока не все страницы переведены, каркас отдаёт им и контекст UDashboardGroup: кнопки UDashboardNavbar
// (гамбургер на телефоне) и UDashboardSidebarCollapse управляют этим же меню. Убрать вместе с Nuxt UI.
import { provideDashboardContext } from '@nuxt/ui/utils/dashboard'

const shell = useAppShell()

provideDashboardContext({
  storage: 'cookie',
  storageKey: 'dashboard',
  persistent: false,
  unit: 'rem',
  sidebarOpen: shell.mobileOpen,
  toggleSidebar: shell.toggleMobile,
  sidebarCollapsed: shell.collapsed,
  collapseSidebar: shell.setCollapsed,
})

// окно стало шире телефонного — выезжающее меню закрывается само, а не остаётся «открытым» поверх страницы
const desktop = useMediaQuery('(min-width: 901px)')
watch(desktop, (d) => { if (d) shell.closeMobile() })
</script>

<template>
  <div class="flex h-dvh min-h-0 w-full overflow-hidden bg-default">
    <AppSidebar />
    <div class="flex min-w-0 flex-1 flex-col">
      <slot />
    </div>
  </div>
</template>
