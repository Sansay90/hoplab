<script setup lang="ts">
// Настройки по группам — вкладками со своими адресами: профиль и аккаунт; уведомления, единицы и звук — для этого
// устройства. Группы — pages/settings/, разделы — components/settings/. Оборудование — своим пунктом меню (pages/equipment.vue).
// Вкладки — свои ссылки в виде WlNavigationMenu, а не он сам: у ссылок Legato с `to` активность берётся из роутера
// (isActive без точного совпадения) и проп active не действует — «Профиль» (/settings) горел бы и на вложенных адресах.

definePageMeta({ auth: 'user', teaser: 'settings', title: 'Настройки' })

const route = useRoute()
const TABS = [
  { key: 'profile', label: 'Профиль', icon: 'i-lucide-user', to: '/settings', exact: true },
  { key: 'notifications', label: 'Уведомления и вид', icon: 'i-lucide-bell', to: '/settings/notifications', exact: false },
]
// вкладка выбрана по адресу: «Профиль» — только сам /settings, остальные — со всем, что под ними
const tabs = computed(() => TABS.map(t => ({ ...t, active: t.exact ? route.path === t.to : route.path.startsWith(t.to) })))
</script>

<template>
  <PagePanel id="settings">
    <template #header>
      <PageNavbar title="Настройки">
        <template #leading>
          <PageSidebarToggle />
        </template>
      </PageNavbar>
      <PageToolbar>
        <nav aria-label="Разделы настроек" class="-mx-1 flex flex-1 flex-wrap gap-1">
          <NuxtLink
            v-for="t in tabs"
            :key="t.key"
            :to="t.to"
            :aria-current="t.active ? 'page' : undefined"
            class="inline-flex items-center gap-2 rounded-(--wl-corner-control-sm) px-3 py-2 text-base transition hover:bg-(--wl-bg-hover) focus-visible:outline-2 focus-visible:outline-(--wl-focus-color)"
            :class="t.active ? 'bg-(--wl-bg-hover) font-medium text-(--wl-accent)' : 'text-highlighted'"
          >
            <Icon :name="t.icon" class="size-5 shrink-0" />
            {{ t.label }}
          </NuxtLink>
        </nav>
      </PageToolbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-3xl space-y-6">
        <NuxtPage />
      </div>
    </template>
  </PagePanel>
</template>
