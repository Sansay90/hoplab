<script setup lang="ts">
import type { RecipeDraft } from '@hoplab/core'
import { blankRecipe, calcRecipe, toDraft, toRecipe, validateRecipe, waterVolumes } from '@hoplab/core'
import { WlAlert, WlButton, WlIconButton, WlSpinner, WlTag, useWlToast } from 'legato-ui'
// Создание и правка рецепта. id = null — новый (from — копия существующего). Разделы формы — editor/.

const props = defineProps<{ id: string | null; from?: string | null }>()

const { $api } = useNuxtApp()
const { exec, pending } = useCommand()
const confirm = useConfirm()
const toast = useWlToast()

// исходные данные: рецепт (свой — правка, from — копия), ограничения пивоварни и профиль оборудования
const sourceId = computed(() => props.id ?? props.from ?? null)
const { data: source, status, error } = useRecipe(sourceId)
const { data: limits, error: limitsError } = useLimits()
const { data: equipment, status: equipmentStatus, error: equipmentError } = useEquipment()
useErrorToast(error, limitsError, equipmentError)

const draft = ref<RecipeDraft | null>(null)
const saved = ref('')                    // сохранённая версия — чтобы знать, есть ли правки

const dirty = computed(() => !!draft.value && JSON.stringify(draft.value) !== saved.value)
const errors = computed(() => (draft.value && limits.value ? validateRecipe(draft.value, limits.value) : []))
const back = computed(() => (props.id ? `/recipes/${props.id}` : '/recipes'))

const calc = computed(() => (draft.value ? calcRecipe(draft.value) : null))
const volumes = computed(() => waterVolumes(draft.value ?? {}, equipment.value?.evaporation))

// форма — один раз, когда всё загружено (без профиля оборудования — со средними цифрами); дальше её правит человек
const settled = (s: string) => s === 'success' || s === 'error'
const ready = computed(() => !!limits.value && settled(status.value) && settled(equipmentStatus.value))

function init() {
  const base = source.value
  if (!props.id) {
    draft.value = base ? { ...toDraft(base), name: `${base.name} (копия)` } : blankRecipe(equipment.value ?? null)
    saved.value = base ? '' : JSON.stringify(draft.value)   // копия — уже правка, пустой новый — ещё нет
    return
  }
  if (!base) return navigateTo('/recipes', { replace: true })
  if (!base.meta.canEdit) {                                // чужой рецепт — правится своя копия
    toast.info('Это чужой рецепт', { detail: 'Правки сохранятся в вашу копию.' })
    return navigateTo({ path: '/recipes/new', query: { from: props.id } }, { replace: true })
  }
  draft.value = toDraft(base)
  saved.value = JSON.stringify(draft.value)
}
watch(sourceId, () => { draft.value = null })            // другой рецепт — форма заново
watch([ready, sourceId], () => ready.value && !draft.value && init(), { immediate: true })

async function canLeave() {
  return !dirty.value || await confirm({
    title: 'Есть несохранённые изменения',
    description: 'Если уйти, правки в рецепте пропадут.',
    confirmLabel: 'Отбросить изменения',
    color: 'warning',
  })
}
onBeforeRouteLeave(canLeave)
// перезагрузка, закрытие вкладки, полный переход — браузер спросит сам
useEventListener('beforeunload', (e: BeforeUnloadEvent) => {
  if (!dirty.value) return
  e.preventDefault()
  e.returnValue = ''
})

async function save() {
  if (!draft.value || errors.value.length) return
  const body = toRecipe(draft.value)
  const res = await exec(() => (props.id
    ? $api('/api/recipes/{rid}', { method: 'PUT', path: { rid: props.id }, body })
    : $api('/api/recipes', { method: 'POST', body })), 'Рецепт сохранён')
  if (!res) return
  saved.value = JSON.stringify(draft.value)
  await refreshNuxtData(recipeKey(res.id))               // страница рецепта читает его по тому же ключу
  await navigateTo(`/recipes/${res.id}`, { replace: !props.id })
}
</script>

<template>
  <PagePanel id="recipe-editor">
    <template #header>
      <PageNavbar :title="id ? 'Правка рецепта' : 'Новый рецепт'">
        <template #leading>
          <WlIconButton icon="i-lucide-arrow-left" :to="back" aria-label="Назад" />
        </template>
        <template v-if="draft" #right>
          <WlTag v-if="dirty" tone="warning" size="sm" class="hidden sm:inline-flex">не сохранён</WlTag>
          <WlButton variant="ghost" :to="back">Отмена</WlButton>
          <WlButton variant="primary" :loading="pending" :disabled="!!errors.length || (!!id && !dirty)" @click="save">
            <template #icon><Icon name="i-lucide-save" class="size-5" /></template>
            Сохранить
          </WlButton>
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div v-if="!draft || !limits" class="m-auto">
        <WlSpinner size="lg" />
      </div>

      <div v-else class="mx-auto grid w-full max-w-7xl gap-6 pb-6 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div class="min-w-0 space-y-6">
          <RecipeEditorGeneral v-model="draft" :calc="calc" />

          <!-- из чего пиво: вода, солод, хмель, дрожжи — потом всё остальное -->
          <RecipeEditorWater v-model="draft.water" :volumes="volumes" :evaporation="equipment?.evaporation ?? undefined" :boil-minutes="draft.boil?.minutes ?? 0" />
          <RecipeEditorFermentables v-model="draft.fermentables" />
          <RecipeEditorHops v-model="draft.hops" :boil-minutes="draft.boil?.minutes ?? null" :volume="draft.batch.volume" />
          <RecipeEditorYeasts v-model="draft.yeasts" />
          <RecipeEditorMiscs v-model="draft.miscs" />
          <RecipeEditorProgram v-model="draft" :limits="limits" />
          <RecipeEditorFermentation v-model="draft.fermentation" />
        </div>

        <aside class="space-y-4 xl:sticky xl:top-0 xl:self-start">
          <RecipeEditorSummary v-model="draft" :calc="calc" />

          <WlAlert v-if="errors.length" tone="danger" title="Пока нельзя сохранить">
            <ul class="mt-1 list-disc space-y-0.5 pl-4">
              <li v-for="e in errors" :key="e">{{ e }}</li>
            </ul>
          </WlAlert>
        </aside>
      </div>
    </template>
  </PagePanel>
</template>
