<script setup lang="ts">
import { WlButton, WlCard, WlSlider, WlSwitch } from 'legato-ui'

const brewery = useBreweryStore()
const { exec } = useCommand()
const confirm = useConfirm()
const manualOpen = ref(false)
const programActive = computed(() => brewery.phase.running || brewery.phase.paused)

async function setPower(on: boolean) {
  if (!on && programActive.value && !await confirm({
    title: 'Выключить пивоварню?',
    description: 'Программа остановится, продолжить её с того же места не получится.',
    confirmLabel: 'Выключить',
    confirmIcon: 'i-lucide-power',
  })) return
  await exec(() => brewery.setPower(on), on ? 'Пивоварня включена' : 'Пивоварня выключена')
}

// ползунок двигается локально, команда уходит, когда его отпустили
const flow = ref(5)
watch(() => brewery.snapshot?.flow, (f) => { if (f != null) flow.value = f }, { immediate: true })

const rows = computed(() => [
  {
    key: 'power', icon: 'i-lucide-power', title: 'Питание', hint: 'Ожидание ↔ включена',
    value: !!brewery.snapshot?.power,
    set: setPower,
  },
  {
    key: 'pump', icon: 'i-lucide-waves', title: 'Насос', hint: 'Рециркуляция',
    value: !!brewery.snapshot?.pump,
    set: (on: boolean) => exec(() => brewery.setPump(on)),
  },
])
</script>

<template>
  <WlCard class="min-w-0" :pt="{ content: { class: 'sm:p-6' } }">
    <div class="text-sm font-medium uppercase tracking-wider text-muted">Управление</div>

    <div class="mt-2 divide-y divide-default">
      <div v-for="r in rows" :key="r.key" class="flex items-center justify-between gap-4 py-4">
        <div class="flex items-center gap-3">
          <Icon :name="r.icon" class="size-5 text-muted" />
          <div>
            <div class="font-medium text-highlighted">{{ r.title }}</div>
            <div class="text-sm text-muted">{{ r.hint }}</div>
          </div>
        </div>
        <WlSwitch :model-value="r.value" :disabled="!brewery.online" :aria-label="r.title" @update:model-value="r.set" />
      </div>

      <div class="flex items-center gap-3 py-4">
        <span class="w-14 text-sm text-muted">Поток</span>
        <!-- change — у самого ползунка (input type=range): срабатывает, когда его отпустили -->
        <WlSlider
          v-model="flow"
          :min="0"
          :max="10"
          :step="1"
          :disabled="!brewery.online"
          aria-label="Поток"
          class="flex-1"
          @change="exec(() => brewery.setFlow(flow))"
        />
        <span class="num w-6 text-right font-semibold text-highlighted">{{ flow }}</span>
      </div>

      <div class="pt-4">
        <WlButton block variant="soft" tone="neutral" :disabled="!brewery.online || programActive" @click="manualOpen = true">
          <template #icon><Icon name="i-lucide-sliders-horizontal" class="size-5" /></template>
          Ручной режим
        </WlButton>
      </div>
    </div>

    <BrewManualSlideover v-model:open="manualOpen" />
  </WlCard>
</template>
