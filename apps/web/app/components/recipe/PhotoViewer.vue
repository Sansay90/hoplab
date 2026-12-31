<script setup lang="ts">
// Фото пива крупно: листание стрелками и клавишами, подпись автора и лицензии чужого снимка.
// index — какое открыто (null — закрыто); to — ссылка «К рецепту»; removable — кнопка «Удалить» (событие remove).
import type { Photo } from '~/types'
import { SEP } from '@hoplab/core'
import { WlButton, WlDialog, WlIconButton } from 'legato-ui'

const props = defineProps<{ photos: Photo[]; title?: string; to?: string; removable?: boolean }>()
const index = defineModel<number | null>('index', { default: null })
const emit = defineEmits<{ remove: [photo: Photo] }>()
const photoUrl = usePhotoUrl()

const open = computed({
  get: () => index.value != null,
  set: (v) => { if (!v) index.value = null },
})
const shown = computed(() => (index.value == null ? null : props.photos[index.value] ?? null))
function step(d: number) {
  const n = props.photos.length
  if (index.value != null && n) index.value = (index.value + d + n) % n
}
onKeyStroke('ArrowLeft', () => open.value && step(-1))
onKeyStroke('ArrowRight', () => open.value && step(1))

const date = (p: Photo) => new Date(p.createdAt * 1000).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
</script>

<template>
  <!-- окно без своей шапки: снимок во всю ширину, закрыть — кнопкой поверх него; название — в aria-label -->
  <WlDialog
    v-model:visible="open"
    :aria-label="title || 'Фото пива'"
    :closable="false"
    dismissible
    width="64rem"
    fullscreen="mobile"
    :pt="{ content: { class: 'p-0' } }"
  >
    <div v-if="shown" class="relative overflow-hidden rounded-t-(--wl-dialog-radius) bg-black">
      <img :src="photoUrl(shown.id)" alt="" class="mx-auto max-h-[78vh] w-auto object-contain">
      <template v-if="photos.length > 1">
        <WlIconButton icon="i-lucide-chevron-left" variant="secondary" class="absolute top-1/2 left-3 -translate-y-1/2 rounded-full" aria-label="Предыдущее" @click="step(-1)" />
        <WlIconButton icon="i-lucide-chevron-right" variant="secondary" class="absolute top-1/2 right-3 -translate-y-1/2 rounded-full" aria-label="Следующее" @click="step(1)" />
      </template>
      <WlIconButton icon="i-lucide-x" variant="secondary" class="absolute top-3 right-3 rounded-full" aria-label="Закрыть" @click="open = false" />
    </div>
    <div v-if="shown" class="flex items-center gap-3 px-4 py-3 text-base">
      <div class="min-w-0">
        <div class="truncate">
          <span v-if="title" class="font-medium text-highlighted">{{ title }}{{ SEP }}</span>
          <span class="num text-muted">{{ (index ?? 0) + 1 }} из {{ photos.length }}{{ SEP }}{{ date(shown) }}</span>
        </div>
        <div v-if="shown.credit" class="truncate text-sm text-muted" :title="shown.credit">Фото: {{ shown.credit }}</div>
      </div>
      <span class="flex-1" />
      <WlButton v-if="to" :to="to" variant="ghost" icon-position="end" class="shrink-0">
        К рецепту
        <template #icon><Icon name="i-lucide-arrow-right" class="size-5" /></template>
      </WlButton>
      <WlButton v-if="removable" variant="ghost" tone="danger" class="shrink-0" @click="emit('remove', shown)">
        <template #icon><Icon name="i-lucide-trash-2" class="size-5" /></template>
        Удалить
      </WlButton>
    </div>
  </WlDialog>
</template>
