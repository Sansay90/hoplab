<script setup lang="ts">
// Комментарий: автор (ник — ссылкой на его страницу), когда, текст; нравится / не нравится (за своё — нельзя),
// ответить, изменить своё, удалить своё (администратору — любое). Удалённый с ответами — «Комментарий удалён».
import type { Comment } from '~/types'
import { WlButton, WlTextarea } from 'legato-ui'

const props = defineProps<{ comment: Comment }>()
const emit = defineEmits<{ reply: []; vote: [pressed: 1 | -1]; save: [text: string]; remove: [] }>()

const editing = ref(false)
const draft = ref('')

function startEdit() {
  draft.value = props.comment.text
  editing.value = true
}

function save() {
  emit('save', draft.value.trim())
  editing.value = false
}
</script>

<template>
  <p v-if="comment.deleted" class="text-base text-dimmed italic">Комментарий удалён</p>
  <div v-else class="flex gap-3">
    <UserAvatar v-if="comment.author" :user="comment.author" class="size-9" />
    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-baseline gap-x-2 text-base">
        <NuxtLink v-if="comment.author?.name" :to="brewerPath(comment.author.name)" class="font-semibold text-highlighted hover:underline">
          {{ comment.author.name }}
        </NuxtLink>
        <span v-else class="font-semibold text-highlighted">{{ UNKNOWN_BREWER }}</span>
        <NuxtTime :datetime="comment.createdAt * 1000" relative locale="ru-RU" class="text-dimmed" />
        <span v-if="comment.edited" class="text-dimmed">изменён</span>
      </div>

      <div v-if="editing" class="mt-2 space-y-2">
        <WlTextarea v-model="draft" auto-resize :rows="2" :max-rows="12" class="w-full" aria-label="Текст комментария" autofocus />
        <div class="flex gap-2">
          <WlButton variant="primary" :disabled="!draft.trim()" @click="save">Сохранить</WlButton>
          <WlButton variant="ghost" @click="editing = false">Отмена</WlButton>
        </div>
      </div>
      <p v-else class="mt-1 text-base break-words whitespace-pre-line text-default">{{ comment.text }}</p>

      <div v-if="!editing" class="mt-1.5 -ms-2 flex flex-wrap items-center gap-0.5">
        <WlButton
          :variant="comment.vote === 1 ? 'soft' : 'ghost'"
          :disabled="comment.canEdit"
          :aria-pressed="comment.vote === 1"
          aria-label="Нравится"
          @click="emit('vote', 1)"
        >
          <template #icon><Icon name="i-lucide-thumbs-up" class="size-5" /></template>
          <span class="num">{{ comment.likes }}</span>
        </WlButton>
        <WlButton
          :variant="comment.vote === -1 ? 'soft' : 'ghost'"
          :disabled="comment.canEdit"
          :aria-pressed="comment.vote === -1"
          aria-label="Не нравится"
          @click="emit('vote', -1)"
        >
          <template #icon><Icon name="i-lucide-thumbs-down" class="size-5" /></template>
          <span class="num">{{ comment.dislikes }}</span>
        </WlButton>
        <WlButton variant="ghost" @click="emit('reply')">
          <template #icon><Icon name="i-lucide-reply" class="size-5" /></template>
          Ответить
        </WlButton>
        <WlButton v-if="comment.canEdit" variant="ghost" @click="startEdit">
          <template #icon><Icon name="i-lucide-pencil" class="size-5" /></template>
          Изменить
        </WlButton>
        <WlButton v-if="comment.canDelete" variant="ghost" @click="emit('remove')">
          <template #icon><Icon name="i-lucide-trash-2" class="size-5" /></template>
          Удалить
        </WlButton>
      </div>
    </div>
  </div>
</template>
