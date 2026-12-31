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
    return { icon: 'i-lucide-search-x', title: 'Такой страницы нет', text: 'Рецепт удалили или сняли с публикации — или в ссылке опечатка.' }
  }
  return {
    icon: 'i-lucide-triangle-alert',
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
    <div class="flex flex-col items-center gap-2 text-center">
      <p class="num text-6xl font-semibold text-dimmed" aria-hidden="true">{{ status }}</p>
      <WlEmpty :icon="view.icon" :title="view.title" :description="view.text">
        <template #action>
          <WlButton variant="primary" size="lg" @click="toCatalog">
            <template #icon><Icon name="i-lucide-book-open" class="size-5" /></template>
            В каталог рецептов
          </WlButton>
        </template>
      </WlEmpty>
    </div>
  </main>
</template>
