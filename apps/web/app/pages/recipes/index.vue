<script setup lang="ts">
// Каталог: опубликованные рецепты и свои. Рендерится на сервере — для поисковиков и превью ссылок.
import { WlButton, WlEmpty, WlInput, WlSelect } from 'legato-ui'

const brewery = useBreweryStore()
const auth = useAuthStore()

const DESCRIPTION = 'Рецепты домашнего пива от пивоваров: засыпь, хмель, дрожжи, вода и программа затирания. '
  + 'Плотность, горечь, цвет и крепость считаются по ингредиентам.'
useSeoMeta({ title: 'Рецепты пива', description: DESCRIPTION, ogTitle: 'Рецепты пива', ogDescription: DESCRIPTION, ogType: 'website' })

// опубликованные рецепты всех и свои; после входа и выхода список другой
const { data: list, status, error } = useApi('/api/recipes', { key: 'recipes', watch: [() => auth.user?.id], default: () => [] })
const loaded = computed(() => status.value === 'success')
useErrorToast(error)

// раздел — из адреса, его выбирают в меню: ?scope=mine — только свои (и неопубликованные), ?scope=favorites — избранные.
// Гостю — всегда все: своих и избранных у него нет
const route = useRoute()
const scope = computed<'all' | 'mine' | 'favorites'>(() => {
  const s = route.query.scope
  return auth.user && (s === 'mine' || s === 'favorites') ? s : 'all'
})
const title = computed(() => ({ all: 'Рецепты', mine: 'Мои рецепты', favorites: 'Избранное' })[scope.value])

const query = ref('')
const styleCode = ref<string>('all')
const sort = ref<'recent' | 'name' | 'brews'>('recent')

const styleItems = computed(() => {
  const seen = new Map<string, string>()
  for (const r of list.value) {
    if (r.style) seen.set(r.style.code ?? 'custom', r.style.code ? styleLabel(r.style) : 'Авторские')
  }
  return [{ label: 'Все стили', value: 'all' }, ...[...seen].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ label, value }))]
})

const SORTS = [
  { label: 'Недавние', value: 'recent' },
  { label: 'По названию', value: 'name' },
  { label: 'Чаще варили', value: 'brews' },
]

const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  const found = list.value.filter((r) => {
    if (scope.value === 'mine' && !r.mine) return false
    if (scope.value === 'favorites' && !r.favorite) return false
    const key = r.style ? r.style.code ?? 'custom' : null
    if (styleCode.value !== 'all' && key !== styleCode.value) return false
    return !q || r.name.toLowerCase().includes(q) || r.style?.name.toLowerCase().includes(q) || r.style?.code?.toLowerCase() === q
  })
  if (sort.value === 'name') return [...found].sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  if (sort.value === 'brews') return [...found].sort((a, b) => b.brews - a.brews || (b.lastBrewedAt ?? 0) - (a.lastBrewedAt ?? 0))
  return found                             // сервис отдаёт недавно изменённые первыми
})
</script>

<template>
  <PagePanel id="recipes">
    <template #header>
      <PageNavbar :title="title">
        <template #leading>
          <PageSidebarToggle />
        </template>
        <template #right>
          <WlButton v-if="auth.user" variant="primary" to="/recipes/new">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Новый рецепт
          </WlButton>
          <WlButton v-else variant="soft" tone="accent" to="/recipes/new">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Добавить свой рецепт
          </WlButton>
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <WlEmpty
        v-if="loaded && !list.length && !auth.user"
        icon="i-lucide-book-open"
        title="Опубликованных рецептов пока нет"
        description="Здесь появятся рецепты, которыми поделились пивовары."
        class="m-auto"
      >
        <template #action>
          <WlButton variant="primary" size="lg" to="/recipes/new">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Добавить свой рецепт
          </WlButton>
        </template>
      </WlEmpty>
      <WlEmpty
        v-else-if="loaded && !list.length"
        icon="i-lucide-book-open"
        title="Рецептов пока нет"
        description="Засыпь, хмель, дрожжи и программа для пивоварни — всё в одном рецепте."
        class="m-auto"
      >
        <template #action>
          <WlButton variant="primary" size="lg" to="/recipes/new">
            <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
            Новый рецепт
          </WlButton>
        </template>
      </WlEmpty>

      <div v-else class="mx-auto w-full max-w-7xl space-y-5">
        <div class="flex flex-wrap items-center gap-2">
          <WlInput v-model="query" placeholder="Название или стиль" aria-label="Поиск по названию или стилю" class="min-w-56 flex-1 sm:max-w-80">
            <template #prefix><Icon name="i-lucide-search" class="size-5 text-muted" /></template>
          </WlInput>
          <WlSelect v-model="styleCode" :options="styleItems" option-label="label" option-value="value" aria-label="Стиль" class="w-auto min-w-44" />
          <span class="flex-1" />
          <!-- значок сортировки — в выбранном значении: своего места для значка у WlSelect нет -->
          <WlSelect v-model="sort" :options="SORTS" option-label="label" option-value="value" aria-label="Порядок" class="w-auto min-w-40">
            <template #value="{ option }">
              <span class="flex items-center gap-2">
                <Icon name="i-lucide-arrow-up-down" class="size-5 shrink-0 text-muted" />{{ option?.label }}
              </span>
            </template>
          </WlSelect>
        </div>

        <div v-if="shown.length" class="grid auto-rows-fr gap-4 md:grid-cols-2 2xl:grid-cols-3">
          <RecipeCard
            v-for="r in shown"
            :key="r.id"
            :recipe="r"
            :in-device="r.id === brewery.snapshot?.deviceRecipe?.id"
          />
        </div>
        <WlEmpty
          v-else-if="loaded && scope === 'mine' && !list.some(r => r.mine)"
          icon="i-lucide-notebook-pen"
          title="Своих рецептов пока нет"
          description="Новый рецепт виден только вам, пока вы его не опубликуете."
        >
          <template #action>
            <WlButton variant="primary" size="lg" to="/recipes/new">
              <template #icon><Icon name="i-lucide-plus" class="size-5" /></template>
              Новый рецепт
            </WlButton>
          </template>
        </WlEmpty>
        <WlEmpty
          v-else-if="loaded && scope === 'favorites' && !list.some(r => r.favorite)"
          icon="i-lucide-bookmark"
          title="В избранном пока пусто"
          description="Отмечайте рецепты закладкой — они появятся здесь."
        >
          <template #action>
            <WlButton variant="primary" size="lg" to="/recipes">
              <template #icon><Icon name="i-lucide-book-open" class="size-5" /></template>
              Все рецепты
            </WlButton>
          </template>
        </WlEmpty>
        <WlEmpty v-else-if="loaded" icon="i-lucide-search-x" title="Ничего не нашлось" description="Измените запрос или фильтр по стилю." />
      </div>
    </template>
  </PagePanel>
</template>
