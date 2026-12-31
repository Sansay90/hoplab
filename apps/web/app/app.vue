<script setup lang="ts">
import { ru } from '@nuxt/ui/locale'
import { WlToast } from 'legato-ui'

// заголовок вкладки и превью ссылок: страница задаёт своё название, сайт — дописывается
const SITE_NAME = 'Hoplab'
useSeoMeta({ titleTemplate: t => (t && t !== SITE_NAME ? `${t} — ${SITE_NAME}` : SITE_NAME), ogSiteName: SITE_NAME, ogLocale: 'ru_RU' })
</script>

<template>
  <!-- UApp (Nuxt UI) — пока не все страницы переведены на Legato UI: его тосты, окна и подсказки
       (docs/design/legato-migration.md). Тосты и подтверждения Legato — WlToast и AppConfirm -->
  <UApp :locale="ru" :toaster="{ position: 'top-right', ui: { viewport: 'top-[4.5rem]' } }">
    <!-- окна Legato, общие на приложение, — до страницы: их телепорты в <body> должны идти в том же порядке, что
         при отрисовке на сервере, а страница там отрисовывается позже (асинхронно) -->
    <WlToast position="top-right" />
    <AppConfirm />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <AuthDrawer />
  </UApp>
</template>
