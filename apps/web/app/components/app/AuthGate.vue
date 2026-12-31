<script setup lang="ts">
// Закрытый раздел: меню показывает все разделы, а здесь вместо страницы — чем раздел хорош и как в него попасть.
// teaser — какой раздел показываем (meta.teaser страницы).
import { WlButton, WlEmpty } from 'legato-ui'

type Teaser = 'brew' | 'recipe' | 'settings'

const props = defineProps<{ title?: string; admin?: boolean; teaser?: Teaser }>()
const auth = useAuthStore()
const drawer = useAuthDrawer()

const TEASERS: Record<Teaser, { icon: string; title: string; points: { icon: string; text: string }[] }> = {
  brew: {
    icon: 'i-lucide-flame',
    title: 'Варка с телефона',
    points: [
      { icon: 'i-lucide-thermometer', text: 'Температура и шаги затирания вживую, с графиком' },
      { icon: 'i-lucide-bell-ring', text: 'Напоминания о закладках хмеля — даже когда вкладка закрыта' },
      { icon: 'i-lucide-history', text: 'Каждая варка сохраняется: температура, события, электричество' },
    ],
  },
  recipe: {
    icon: 'i-lucide-notebook-pen',
    title: 'Свои рецепты',
    points: [
      { icon: 'i-lucide-calculator', text: 'Плотность, горечь, цвет и крепость считаются по ингредиентам' },
      { icon: 'i-lucide-droplets', text: 'Вода: соли, ионный профиль, объёмы затора и промывки' },
      { icon: 'i-lucide-globe', text: 'Рецепт виден только вам, пока вы его не опубликуете' },
    ],
  },
  settings: {
    icon: 'i-lucide-sliders-horizontal',
    title: 'Расчёты под вашу систему',
    points: [
      { icon: 'i-lucide-gauge', text: 'Эффективность и испарение вашего оборудования — в каждом рецепте' },
      { icon: 'i-lucide-bell', text: 'Уведомления о варке на телефон и компьютер' },
      { icon: 'i-lucide-plug', text: 'Пивоварня Easy Brew Connect — на связи из любого места' },
    ],
  },
}
const pitch = computed(() => (props.teaser ? TEASERS[props.teaser] : null))
</script>

<template>
  <PagePanel id="auth-gate">
    <template #header>
      <PageNavbar :title="title">
        <template #leading>
          <PageSidebarToggle />
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <WlEmpty
        v-if="admin"
        icon="i-lucide-shield"
        title="Раздел для администраторов"
        :description="auth.user ? 'Попросите администратора выдать вам права, если они нужны.' : 'Войдите под учётной записью администратора.'"
        class="m-auto"
      >
        <template v-if="!auth.user" #action>
          <WlButton variant="primary" size="lg" @click="drawer.show('login')">
            <template #icon><Icon name="i-lucide-log-in" class="size-5" /></template>
            Войти
          </WlButton>
        </template>
      </WlEmpty>

      <div v-else class="m-auto w-full max-w-md py-6">
        <div class="grid size-12 place-items-center rounded-xl bg-primary/15 text-primary">
          <Icon :name="pitch?.icon ?? 'i-lucide-lock-keyhole'" class="size-6" />
        </div>
        <h2 class="mt-6 text-2xl font-semibold text-balance text-highlighted">{{ pitch?.title ?? 'Раздел доступен после входа' }}</h2>
        <p class="mt-2 text-muted">Доступно после регистрации — бесплатно, нужна только почта.</p>

        <ul v-if="pitch" class="mt-6 space-y-3">
          <li v-for="p in pitch.points" :key="p.text" class="flex gap-3">
            <Icon :name="p.icon" class="mt-0.5 size-5 shrink-0 text-primary" />
            <span class="text-default">{{ p.text }}</span>
          </li>
        </ul>

        <div class="mt-8 flex flex-wrap items-center gap-x-4 gap-y-3">
          <WlButton variant="primary" size="lg" @click="drawer.show('register')">Зарегистрироваться</WlButton>
          <WlButton variant="link" size="lg" @click="drawer.show('login')">У меня есть аккаунт</WlButton>
        </div>
      </div>
    </template>
  </PagePanel>
</template>
