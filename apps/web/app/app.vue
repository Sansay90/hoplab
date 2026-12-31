<script setup lang="ts">
import { WlToast } from 'legato-ui'

// заголовок вкладки и превью ссылок: страница задаёт своё название, сайт — дописывается
const SITE_NAME = 'Hoplab'
useSeoMeta({ titleTemplate: t => (t && t !== SITE_NAME ? `${t} — ${SITE_NAME}` : SITE_NAME), ogSiteName: SITE_NAME, ogLocale: 'ru_RU' })
</script>

<template>
  <!-- Legato UI подключён в plugins/legato.ts (русская локаль, ссылки, иконки, сервисы тостов и подтверждений).
       Окна, общие на приложение, — до страницы: их телепорты в <body> должны идти в том же порядке, что при
       отрисовке на сервере, а страница там отрисовывается позже (асинхронно) -->
  <WlToast position="top-right" />
  <AppConfirm />
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <AuthDrawer />
</template>
