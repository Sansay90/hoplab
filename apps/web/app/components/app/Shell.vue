<script setup lang="ts">
// Каркас приложения на Legato: боковое меню (AppSidebar) и страница (PagePanel внутри слота) во всю высоту окна;
// прокручивается тело страницы, а не окно (docs/design/legato-migration.md, «Каркас страницы»).
const shell = useAppShell()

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
