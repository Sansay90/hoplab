<script setup lang="ts">
import { calcRecipe, waterVolumes } from '@hoplab/core'
import { WlCard, WlIconButton, WlSpinner } from 'legato-ui'
// Рецепт: свой или опубликованный. Рендерится на сервере — для превью ссылок и поисковиков; вошедшему — по его cookie.
// Разделы — components/recipe/view/, действия в шапке — view/Actions.vue.
const route = useRoute()
const auth = useAuthStore()

const id = computed(() => route.params.id as string)
const { data: recipe, error } = await useRecipe(id)
const { data: equipment, error: equipmentError } = useEquipment()
useErrorToast(equipmentError)

// рецепта нет, он закрыт или сервис не ответил — страница ошибки (error.vue) с честным кодом: 404, 5xx
const failure = (e: unknown) => createError({
  status: isOffline(e) ? 503 : errorStatus(e) ?? 500,
  message: errorText(e),
  fatal: true,
})
if (error.value) throw failure(error.value)
watch(error, e => e && !auth.expiredOn && showError(failure(e)))   // вход истёк — поверх панель входа

const style = computed(() => styleOf(recipe.value?.style))
const volumes = computed(() => waterVolumes(recipe.value ?? {}, equipment.value?.evaporation))
// показатели — по ингредиентам, как в редакторе (сохранённые targets — снимок для списка); цифры — в панели «Стиль»
const calc = computed(() => (recipe.value ? calcRecipe(recipe.value) : null))

// превью ссылки и поисковики: название, стиль и цифры, начало описания
const description = computed(() => (recipe.value ? recipeDescription(recipe.value, calc.value) : undefined))
useSeoMeta({
  title: () => recipe.value?.name ?? 'Рецепт',
  description,
  ogTitle: () => recipe.value?.name,
  ogDescription: description,
  ogType: 'article',
})
</script>

<template>
  <PagePanel id="recipe">
    <template #header>
      <PageNavbar :title="recipe?.name ?? 'Рецепт'">
        <template #leading>
          <WlIconButton icon="i-lucide-arrow-left" to="/recipes" aria-label="К рецептам" />
        </template>
        <template v-if="recipe" #right>
          <RecipeViewActions :recipe="recipe" :recipe-id="id" />
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div v-if="!recipe" class="m-auto">
        <WlSpinner size="lg" />
      </div>

      <div v-else class="mx-auto grid w-full max-w-7xl gap-6 pb-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div class="min-w-0 space-y-6">
          <RecipeViewIntro :recipe="recipe" :recipe-id="id" :ebc="calc?.ebc" />
          <RecipeWaterSummary v-if="recipe.water && (recipe.water.ratio || recipe.water.additions?.length)" :water="recipe.water" :volumes="volumes" />
          <RecipeViewFermentables v-if="recipe.fermentables?.length" :items="recipe.fermentables" />
          <RecipeViewHops v-if="recipe.hops?.length" :items="recipe.hops" />
          <RecipeViewYeasts v-if="recipe.yeasts?.length" :items="recipe.yeasts" />
          <RecipeViewMiscs v-if="recipe.miscs?.length" :items="recipe.miscs" />
          <RecipeViewProgram :recipe="recipe" />
          <RecipeViewFermentation v-if="recipe.fermentation?.length" :items="recipe.fermentation" :hops="recipe.hops" />
          <!-- якорь: на него ведёт «N комментариев» в шапке рецепта -->
          <RecipeViewComments id="comments" :recipe-id="id" class="scroll-mt-6" />
        </div>

        <aside class="space-y-4 xl:sticky xl:top-0 xl:self-start">
          <WlCard>
            <template #title><span class="text-sm font-medium tracking-wider text-muted uppercase">Стиль</span></template>
            <RecipeStyleRanges :bjcp="style" :custom="!!recipe.style && !recipe.style.code" :og="calc?.og" :fg="calc?.fg" :abv="calc?.abv" :ibu="calc?.ibu" :ebc="calc?.ebc" />
          </WlCard>
          <RecipeViewBatch :recipe="recipe" />
          <!-- свои варки по рецепту — каждому вошедшему: и автору, и тому, кто варит по чужому -->
          <RecipeViewBrews v-if="auth.user" :recipe-id="id" :recipe="recipe" />
        </aside>
      </div>
    </template>
  </PagePanel>
</template>
