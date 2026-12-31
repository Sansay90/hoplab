<script setup lang="ts">
// Пользователи и их роли — только администратору (права — service/app/access.py).
import type { AdminUser, Role } from '~/types'
import { plural, SEP } from '@hoplab/core'
import { WlCard, WlEmpty, WlSelect } from 'legato-ui'

definePageMeta({ auth: 'admin', title: 'Пользователи' })

const { $api } = useNuxtApp()
const auth = useAuthStore()
const { exec } = useCommand()
const { data: users, status, error } = useApi('/api/admin/users', { key: 'admin-users', default: () => [] })
useErrorToast(error)

const ROLES = [
  { label: 'Пользователь', value: 'user' },
  { label: 'Администратор', value: 'admin' },
]

async function setRole(u: AdminUser, role: Role) {
  const saved = await exec(() => $api('/api/admin/users/{uid}/role', { method: 'PUT', path: { uid: u.id }, body: { role } }), 'Роль изменена')
  // не вышло (последний администратор) — список как был, выбор вернётся
  users.value = users.value.map(x => (x.id === u.id && saved ? saved : x))
  if (saved && u.id === auth.user?.id) await auth.refresh()
}

const date = (t: number) => new Date(t * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
</script>

<template>
  <PagePanel id="admin-users">
    <template #header>
      <PageNavbar title="Пользователи">
        <template #leading>
          <PageSidebarToggle />
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-4xl">
        <WlCard v-if="users.length" :pt="{ content: { class: 'p-0' } }">
          <ul class="divide-y divide-default">
            <li v-for="u in users" :key="u.id" class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
              <Icon :name="u.role === 'admin' ? 'i-lucide-shield' : 'i-lucide-circle-user'" class="size-6 shrink-0 text-muted" />
              <!-- на телефоне выбор роли — строкой ниже, под текстом: иначе почта и подробности сжаты в узкий столбец -->
              <div class="min-w-48 flex-1">
                <div class="truncate font-medium text-highlighted">
                  {{ u.email }}<span v-if="u.id === auth.user?.id" class="font-normal text-muted">{{ SEP }}вы</span>
                </div>
                <div class="num text-sm text-muted">
                  с {{ date(u.createdAt) }}{{ SEP }}{{ u.recipes }} {{ plural(u.recipes, 'рецепт', 'рецепта', 'рецептов') }}{{ SEP }}{{ u.emailVerified ? 'почта подтверждена' : u.role === 'admin' ? 'почта не подтверждена — права появятся после подтверждения' : 'почта не подтверждена' }}
                </div>
              </div>
              <WlSelect
                :model-value="u.role"
                :options="ROLES"
                option-label="label"
                option-value="value"
                class="w-44 max-sm:ml-10"
                aria-label="Роль"
                @update:model-value="v => v && setRole(u, v as Role)"
              />
            </li>
          </ul>
        </WlCard>
        <WlEmpty v-else-if="status === 'success'" icon="i-lucide-users" title="Пользователей пока нет" />
      </div>
    </template>
  </PagePanel>
</template>
