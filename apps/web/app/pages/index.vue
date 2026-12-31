<script setup lang="ts">
// «Варка»: идёт партия (варочный день — на пивоварне или без неё) — сразу на её страницу. Иначе — «Сварить»:
// рецепт → партия, и варка живёт там. Состояние и управление пивоварней без партии — у оборудования (настройки).
import { WlButton, WlCard, WlSkeleton } from 'legato-ui'

definePageMeta({ auth: 'user', teaser: 'brew', title: 'Варка' })

const creating = ref(false)
const { list: equipment } = useEquipment()
const paired = computed(() => equipment.value.some(e => e.connected))

const { brew: running, status } = useCurrentBrew()
watch(running, (b) => { if (b) navigateTo(`/brews/${b.id}`, { replace: true }) }, { immediate: true })
</script>

<template>
  <PagePanel id="brew">
    <template #header>
      <PageNavbar title="Варка">
        <template #leading>
          <PageSidebarToggle />
        </template>
        <template #right>
          <WlButton variant="primary" @click="creating = true">
            <template #icon><Icon name="i-lucide-flame" class="size-5" /></template>
            Сварить
          </WlButton>
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div class="mx-auto w-full max-w-3xl">
        <WlSkeleton v-if="running || status === 'pending'" height="16rem" border-radius="var(--wl-card-radius)" />
        <WlCard v-else :pt="{ content: { class: 'p-6 sm:p-8' } }">
          <div class="flex items-start gap-4">
            <span class="grid size-12 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary">
              <Icon name="i-lucide-flame" class="size-7" />
            </span>
            <div>
              <h2 class="text-2xl font-semibold text-highlighted">Сейчас ничего не варится</h2>
              <p class="mt-1 text-base text-muted">
                Выберите рецепт и нажмите «Сварить»: партия получит рецепт под ваше оборудование, а варочный день —
                шаги, замеры, потом брожение и напоминания — будет на её странице.
              </p>
            </div>
          </div>
          <div class="mt-6 flex flex-wrap gap-3">
            <WlButton variant="primary" size="lg" @click="creating = true">
              <template #icon><Icon name="i-lucide-flame" class="size-5" /></template>
              Сварить
            </WlButton>
            <WlButton size="lg" to="/recipes">
              <template #icon><Icon name="i-lucide-book-open" class="size-5" /></template>
              Рецепты
            </WlButton>
            <WlButton size="lg" to="/brews">
              <template #icon><Icon name="i-lucide-notebook-pen" class="size-5" /></template>
              Мои варки
            </WlButton>
            <WlButton variant="ghost" size="lg" to="/equipment">
              <template #icon><Icon name="i-lucide-cooking-pot" class="size-5" /></template>
              Оборудование
            </WlButton>
          </div>
          <p v-if="!paired" class="mt-6 text-sm text-muted">
            Есть Easy Brew Connect? С подключённой пивоварней у партии будут температура вживую, шаги программы
            и напоминания о закладках хмеля.
          </p>
        </WlCard>
      </div>
      <BrewStartModal v-model:open="creating" />
    </template>
  </PagePanel>
</template>
