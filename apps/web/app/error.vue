<script setup lang="ts">
// Страница ошибки: такой страницы нет (404 — и рецепта, которого нет или он закрыт) или сервис не ответил (5xx).
// Отдаётся с этим кодом и при рендере на сервере — поисковики не запомнят её как рецепт.
// Каркаса (меню) здесь нет: ошибка могла случиться в нём самом — страница самодостаточна.
import type { NuxtError } from '#app'
import { WlButton, WlEmpty } from 'legato-ui'

const props = defineProps<{ error: NuxtError }>()

const status = computed(() => props.error.status ?? props.error.statusCode ?? 500)
const view = computed(() => {
  if (status.value === 404) {
    return { title: 'Такой страницы нет', text: 'Рецепт удалили или сняли с публикации — или в ссылке опечатка.' }
  }
  return {
    title: 'Не получилось открыть страницу',
    text: status.value >= 500 ? 'Сервис не отвечает — попробуйте чуть позже.' : props.error.message,
  }
})

// app.vue (и его шаблон заголовка) на странице ошибки не отрисовывается — сайт дописан здесь
useSeoMeta({ title: () => `${view.value.title} — Hoplab`, robots: 'noindex' })

const toCatalog = () => clearError({ redirect: '/recipes' })
</script>

<template>
  <main class="grid min-h-dvh place-items-center bg-default p-6">
    <!-- код ошибки — на месте значка, заголовок страницы — крупно в описании (у WlEmpty заголовок — подзаголовочный) -->
    <WlEmpty class="[--wl-empty-description-max-width:40rem]">
      <template #icon>
        <span class="num text-lg font-semibold text-(--wl-text-accent)">{{ status }}</span>
      </template>
      <h1 class="text-4xl font-bold text-highlighted sm:text-5xl">{{ view.title }}</h1>
      <p class="mt-3 text-lg text-muted">{{ view.text }}</p>
      <template #action>
        <WlButton variant="primary" size="lg" @click="toCatalog">
          <template #icon><Icon name="i-lucide-book-open" class="size-5" /></template>
          В каталог рецептов
        </WlButton>
      </template>
    </WlEmpty>
  </main>
</template>
