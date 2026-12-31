<script setup lang="ts">
// Оборудование — всё, на чём и чем варит пивовар, по группам каталога: варка, помол, охлаждение, брожение,
// измерения, дрожжи, розлив. У каждой единицы своя страница: параметры, заметки, у подключённой пивоварни — связь
// и калибровка. В группе основная варочная система — первой. Каталог не загрузился или вида в нём нет — оборудование
// всё равно видно: в группе «Другое» (без каталога — одним списком).
import type { Equipment } from '~/types'
import { equipmentFacts, SEP } from '@hoplab/core'
import { WlButton, WlCard, WlEmpty, WlSkeleton, WlTag } from 'legato-ui'

definePageMeta({ auth: 'user', title: 'Оборудование' })

const { list, status, error, refresh } = useEquipment()
const { categories, kindOf, status: kindsStatus, error: kindsError } = useEquipmentKinds()
useErrorToast(error)
useErrorToast(kindsError)
const adding = ref(false)

const groups = computed(() => {
  const known = new Set(categories.value.map(c => c.id))
  const out = categories.value
    .map(c => ({ id: c.id, label: c.label, items: list.value.filter(e => e.category === c.id && c.id !== 'other') }))
  const rest = list.value.filter(e => e.category === 'other' || !known.has(e.category))
  out.push({ id: 'rest', label: categories.value.length ? 'Другое' : 'Оборудование', items: rest })
  return out.filter(g => g.items.length)
})
// пока нет списка или каталога — скелетон: без каталога не по чему группировать
const loading = computed(() => (status.value === 'pending' && !list.value.length)
  || (kindsStatus.value === 'pending' && !categories.value.length))
// вид — если название его не повторяет («pH-метр» — не «pH-метр · pH-метр»), и кратко параметры
const line = (e: Equipment) => {
  const k = kindOf(e.kind)
  return [k?.label !== e.name && k?.label, equipmentFacts(e, k)].filter(Boolean).join(SEP)
}
</script>

<template>
  <PagePanel id="equipment">
    <template #header>
      <PageNavbar title="Оборудование">
        <template #leading>
          <PageSidebarToggle />
        </template>
        <template #right>
          <WlButton variant="primary" @click="adding = true">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Добавить
          </WlButton>
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-3xl space-y-6">
        <WlSkeleton v-if="loading" height="12rem" border-radius="var(--wl-card-radius)" />
        <section v-for="g in loading ? [] : groups" :key="g.id">
          <h2 class="mb-2 px-1 text-sm font-medium tracking-wider text-muted uppercase">{{ g.label }}</h2>
          <WlCard :pt="{ content: { class: 'p-0' } }">
            <ul class="divide-y divide-default">
              <li v-for="e in g.items" :key="e.id">
                <NuxtLink :to="`/equipment/${e.id}`" class="flex items-center gap-4 px-4 py-4 transition hover:bg-elevated sm:px-6">
                  <span class="grid size-12 shrink-0 place-items-center rounded-lg" :class="e.main ? 'bg-primary/15 text-primary' : 'bg-elevated text-muted'">
                    <Icon :name="equipmentIcon(e.kind)" class="size-6" />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="flex flex-wrap items-center gap-2">
                      <span class="text-lg font-semibold text-highlighted">{{ e.name }}</span>
                      <WlTag v-if="e.main" tone="accent" size="sm">основная</WlTag>
                      <WlTag v-if="e.kind === 'easybrew'" :tone="e.connected ? 'success' : 'neutral'" size="sm">{{ e.connected ? 'подключена' : 'не подключена' }}</WlTag>
                    </span>
                    <span class="num mt-0.5 block truncate text-base text-muted">{{ line(e) }}</span>
                  </span>
                  <Icon name="i-lucide-chevron-right" class="size-5 shrink-0 text-dimmed" />
                </NuxtLink>
              </li>
            </ul>
          </WlCard>
        </section>

        <WlEmpty v-if="status === 'error' && !list.length" icon="i-lucide-cloud-off" title="Не удалось загрузить оборудование">
          <template #action>
            <WlButton size="lg" @click="refresh()">
              <template #icon><Icon name="i-lucide-rotate-cw" class="size-5" /></template>
              Повторить
            </WlButton>
          </template>
        </WlEmpty>
        <WlCard v-if="!loading && status === 'success' && !list.length">
          <div class="flex items-start gap-4 py-2">
            <span class="grid size-12 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary">
              <Icon name="i-lucide-cooking-pot" class="size-7" />
            </span>
            <div>
              <h2 class="text-xl font-semibold text-highlighted">Оборудования пока нет</h2>
              <p class="mt-1 text-base text-muted">
                Начните с того, на чём варите, — кастрюли, котла или пивоварни: рецепты возьмут её объём и эффективность.
                Ферментеры, кеги, приборы и остальное — тоже сюда.
              </p>
            </div>
          </div>
          <WlButton variant="primary" size="lg" class="mt-6" @click="adding = true">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Добавить оборудование
          </WlButton>
        </WlCard>
      </div>
      <EquipmentModal v-model:open="adding" @saved="refresh()" />
    </template>
  </PagePanel>
</template>
