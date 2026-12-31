<script setup lang="ts">
import type { WlButtonVariant, WlTone } from 'legato-ui'
import type { NextActionId, Tone } from '~/utils/brew'
import { WlButton, WlCard, WlTooltip } from 'legato-ui'

// brewId — карточка на странице партии: «Запустить рецепт» запускает программу именно этой партии
const props = defineProps<{ brewId?: string }>()
const brewery = useBreweryStore()
const { exec, pending } = useCommand()
const confirm = useConfirm()

const a = computed(() => brewery.next)
// крутится только нажатая кнопка, а не все кнопки карточки
const pressed = ref<NextActionId | null>(null)
async function press(id: NextActionId, fn: () => unknown) {
  pressed.value = id
  try {
    await fn()
  } finally {
    pressed.value = null
  }
}

const toneBox: Record<Tone, string> = {
  primary: 'bg-primary/10 text-primary',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/15 text-warning',
  error: 'bg-error/10 text-error',
  info: 'bg-info/10 text-info',
  neutral: 'bg-elevated text-muted',
}

async function startRecipe() {
  const ok = await confirm({
    title: 'Запустить рецепт?',
    description: brewery.snapshot?.deviceRecipe?.name ? `«${brewery.snapshot.deviceRecipe.name}» — нагрев начнётся сразу.` : 'Нагрев начнётся сразу.',
    items: [
      { icon: 'i-lucide-droplets', text: 'в баке достаточно воды', tone: 'text-info' },
      { icon: 'i-lucide-waves', text: 'клапаны выставлены для рециркуляции', tone: 'text-info' },
      { icon: 'i-lucide-wheat', text: 'солод под рукой', tone: 'text-warning' },
    ],
    confirmLabel: 'Запустить',
    confirmIcon: 'i-lucide-play',
  })
  if (ok) await exec(() => brewery.startRecipe(props.brewId), 'Рецепт запущен')
}

interface Action {
  label: string
  icon: string
  variant?: WlButtonVariant
  tone?: WlTone
  size?: 'md' | 'lg'
  to?: string
  onClick?: () => void
  tooltip?: string
}

/** Как выглядит и что делает каждое действие, которое может предложить «Дальше». */
const ACTIONS: Record<NextActionId, Action> = {
  startRecipe: { label: 'Запустить рецепт', icon: 'i-lucide-play', variant: 'primary', size: 'lg', onClick: startRecipe },
  resume: { label: 'Продолжить', icon: 'i-lucide-play', variant: 'primary', size: 'lg', onClick: () => exec(brewery.start) },
  chooseRecipe: { label: 'Выбрать рецепт', icon: 'i-lucide-book-open', variant: 'primary', size: 'lg', to: '/recipes' },
  pause: { label: 'Пауза', icon: 'i-lucide-pause', variant: 'secondary', onClick: () => exec(brewery.pause) },
  ackAddition: {
    label: 'Заложил',
    icon: 'i-lucide-check',
    variant: 'primary',
    tone: 'warning',
    size: 'lg',
    onClick: () => (a.value.addition != null ? exec(() => brewery.ackAddition(a.value.addition!)) : undefined),
  },
  confirmAlert: {
    label: 'Подтвердить',
    icon: 'i-lucide-check',
    variant: 'primary',
    tone: 'warning',
    size: 'lg',
    onClick: () => exec(brewery.confirmAlert, 'Подтверждено'),
  },
}

const buttons = computed(() => a.value.actions.map((id) => {
  const { onClick, ...b } = ACTIONS[id]
  return { id, ...b, onClick: onClick && (() => press(id, onClick)) }
}))
</script>

<template>
  <WlCard
    class="flex h-full min-w-0 flex-col"
    :class="a.attention ? 'ring-2 ring-warning' : ''"
    :pt="{ body: { class: 'flex flex-1 flex-col' }, content: { class: 'flex flex-1 flex-col sm:p-6' } }"
  >
    <div class="text-sm font-medium uppercase tracking-wider text-muted">Дальше</div>

    <div class="mt-4 flex items-start gap-4">
      <div class="grid size-14 shrink-0 place-items-center rounded-2xl" :class="toneBox[a.tone]">
        <Icon :name="a.icon" class="size-7" :class="{ 'soft-pulse': a.attention, 'animate-spin': a.kind === 'wait' }" />
      </div>
      <div class="min-w-0">
        <div class="text-xl font-semibold leading-snug text-highlighted">{{ a.title }}</div>
        <div v-if="a.description" class="mt-1 text-sm text-muted">{{ a.description }}</div>
      </div>
    </div>

    <div v-if="a.countdown != null" class="num mt-6 text-5xl font-semibold tracking-tight text-highlighted">
      {{ fmtDuration(a.countdown) }}
    </div>

    <!-- что ещё показать под действием пивоварни: замеры шага на странице партии -->
    <div v-if="$slots.default" class="mt-6 border-t border-default pt-5">
      <slot />
    </div>

    <div v-if="buttons.length" class="mt-auto flex flex-wrap items-center gap-2 pt-6">
      <template v-for="b in buttons" :key="b.id">
        <WlTooltip :content="b.tooltip" :disabled="!b.tooltip">
          <!-- ссылка («Выбрать рецепт») и действие — разные кнопки: у ссылки нет click и loading -->
          <WlButton v-if="b.to" :to="b.to" :variant="b.variant" :tone="b.tone" :size="b.size">
            <template #icon><Icon :name="b.icon" class="size-5" /></template>
            {{ b.label }}
          </WlButton>
          <WlButton
            v-else
            :variant="b.variant"
            :tone="b.tone"
            :size="b.size"
            :loading="pending && pressed === b.id"
            :disabled="!brewery.online"
            @click="b.onClick?.()"
          >
            <template #icon><Icon :name="b.icon" class="size-5" /></template>
            {{ b.label }}
          </WlButton>
        </WlTooltip>
      </template>
    </div>
  </WlCard>
</template>
