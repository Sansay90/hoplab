<script setup lang="ts">
// Действия с рецептом в шапке: «Сварить» (главное; гостю — панель входа, после входа окно откроется само),
// избранное, правка, копия, публикация, удаление. В пивоварню программа уходит вместе с партией — из «Сварить».
// Что можно — решает сервис (meta.canEdit, meta.canModerate), здесь только кнопки.
import type { WlMenuItem } from 'legato-ui'
import type { RecipeDetail, Visibility } from '~/types'
import { WlButton, WlIconButton, WlMenu, useWlToast } from 'legato-ui'

const props = defineProps<{ recipe: RecipeDetail; recipeId: string }>()

const { $api } = useNuxtApp()
const auth = useAuthStore()
const { exec } = useCommand()
const { exec: execVisibility, pending: visibilityPending } = useCommand()
const confirm = useConfirm()
const favorite = useFavorite()
const drawer = useAuthDrawer()
const toast = useWlToast()

// «Сварить»: вошедшему — окно, гостю — вход; вошёл — окно открывается само
const starting = ref(false)
const wantStart = ref(false)
function start() {
  if (auth.user) {
    starting.value = true
    return
  }
  wantStart.value = true
  drawer.show('login')
}
watch(() => auth.user, (u) => {
  if (u && wantStart.value) {
    wantStart.value = false
    starting.value = true
  }
})

const meta = computed(() => props.recipe.meta)
async function setVisibility(visibility: Visibility) {
  // публиковать — с подтверждённой почтой: сразу сказать и предложить письмо, а не ждать отказа сервиса
  if (visibility === 'public' && !auth.user?.emailVerified) {
    toast.warning('Сначала подтвердите почту', {
      detail: `Ссылка — в письме на ${auth.user?.email}.`,
      action: { label: 'Отправить ещё раз', onClick: () => { exec(() => auth.resendVerify(), 'Письмо отправлено') } },
    })
    return
  }
  if (visibility === 'public' && !await confirm({
    title: 'Опубликовать рецепт в каталоге?',
    description: 'Его смогут найти и сварить другие пивовары.',
    confirmLabel: 'Опубликовать',
    confirmIcon: 'i-lucide-globe',
  })) return
  // снять — тоже с вопросом: кнопка-переключатель в шапке, нажать её случайно легко
  if (visibility === 'private' && !await confirm({
    title: 'Убрать рецепт из каталога?',
    description: 'Другие пивовары перестанут его видеть. Вернуть можно в любой момент.',
    confirmLabel: 'Убрать',
    confirmIcon: 'i-lucide-eye-off',
  })) return
  const done = await execVisibility(() => $api('/api/recipes/{rid}/visibility', { method: 'PUT', path: { rid: props.recipeId }, body: { visibility } }),
    visibility === 'public' ? 'Рецепт опубликован' : 'Рецепт снят с публикации')
  if (done) await refreshNuxtData(recipeKey(props.recipeId))
}

async function remove() {
  const ok = await confirm({
    title: 'Удалить рецепт?',
    description: meta.value.canEdit
      ? `«${props.recipe.name}» будет удалён без возможности восстановления. Варки по нему останутся в «Моих варках».`
      : `«${props.recipe.name}» автора ${brewerName(meta.value.author)} будет удалён без возможности восстановления.`,
    confirmLabel: 'Удалить',
    confirmIcon: 'i-lucide-trash-2',
    color: 'error',
  })
  if (ok && await exec(() => $api('/api/recipes/{rid}', { method: 'DELETE', path: { rid: props.recipeId } }), 'Рецепт удалён')) navigateTo('/recipes')
}

const menu = computed<WlMenuItem[]>(() => {
  const m = meta.value
  const copy: WlMenuItem = {
    key: 'copy',
    label: m.canEdit ? 'Дублировать' : 'Сохранить себе копию',
    icon: 'i-lucide-copy',
    to: { path: '/recipes/new', query: { from: props.recipeId } },
  }
  const publish: WlMenuItem = m.visibility === 'public'
    ? { key: 'publish', label: 'Снять с публикации', icon: 'i-lucide-eye-off', command: () => setVisibility('private') }
    : { key: 'publish', label: 'Опубликовать', icon: 'i-lucide-globe', command: () => setVisibility('public') }
  return [
    copy,
    ...(m.canModerate ? [{ separator: true }, publish] : []),   // свой — переключателем в шапке; здесь — администратору у чужого
    ...(m.canEdit || m.canModerate ? [{ separator: true }, { key: 'remove', label: 'Удалить', icon: 'i-lucide-trash-2', danger: true, command: remove }] : []),
  ]
})
</script>

<template>
  <!-- признаки рецепта — вместе, в верхней строке: видимость своего, избранное. Как у избранного:
       пока нет — действие («Опубликовать»), есть — состояние («Опубликован»), клик — обратно.
       На телефоне у признаков — только значок (подпись — в aria-label) -->
  <WlButton
    v-if="meta.canEdit"
    :variant="meta.visibility === 'public' ? 'soft' : 'secondary'"
    :tone="meta.visibility === 'public' ? 'success' : undefined"
    :aria-pressed="meta.visibility === 'public'"
    :aria-label="meta.visibility === 'public' ? 'Опубликован' : 'Опубликовать'"
    :loading="visibilityPending"
    @click="setVisibility(meta.visibility === 'public' ? 'private' : 'public')"
  >
    <template #icon><Icon name="i-lucide-globe" class="size-5" /></template>
    <span class="hidden sm:inline">{{ meta.visibility === 'public' ? 'Опубликован' : 'Опубликовать' }}</span>
  </WlButton>
  <WlButton
    :variant="meta.favorite ? 'soft' : 'secondary'"
    :aria-pressed="meta.favorite"
    :aria-label="meta.favorite ? 'В избранном' : 'В избранное'"
    @click="favorite.toggle(recipeId, !meta.favorite)"
  >
    <template #icon><Icon :name="meta.favorite ? 'i-lucide-bookmark-check' : 'i-lucide-bookmark'" class="size-5" /></template>
    <span class="hidden sm:inline">{{ meta.favorite ? 'В избранном' : 'В избранное' }}</span>
  </WlButton>
  <WlButton v-if="meta.canEdit" :to="`/recipes/${recipeId}/edit`">
    <template #icon><Icon name="i-lucide-pencil" class="size-5" /></template>
    Изменить
  </WlButton>
  <WlButton variant="primary" @click="start">
    <template #icon><Icon name="i-lucide-flame" class="size-5" /></template>
    Сварить
  </WlButton>
  <BrewStartModal v-model:open="starting" :recipe-id="recipeId" :recipe="recipe" />
  <WlMenu popup :items="menu" placement="bottom" align="end" aria-label="Ещё">
    <template #trigger="{ toggle, attrs }">
      <WlIconButton v-bind="attrs" icon="i-lucide-ellipsis-vertical" aria-label="Ещё" @click="toggle" />
    </template>
  </WlMenu>
</template>
