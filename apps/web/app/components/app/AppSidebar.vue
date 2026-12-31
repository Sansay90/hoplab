<script setup lang="ts">
// Боковое меню на Legato (WlSidebar): разделы, внизу — аккаунт (или «Войти» и тема у гостя) и «Свернуть меню».
// На компьютере сворачивается до значков (AppShell помнит выбор), на телефоне (до 900 px) выезжает поверх страницы:
// выбранный пункт его закрывает. Своей смены маршрута у меню мало: закрытый раздел вместо страницы показывает
// витрину, и маршрут Nuxt тогда не меняется.
import type { WlMenuItem, WlSidebarGroup, WlSidebarItem } from 'legato-ui'
import { WlButton, WlIconButton, WlMenu, WlNavItem, WlSidebar } from 'legato-ui'

const brewery = useBreweryStore()
const auth = useAuthStore()
const shell = useAppShell()
const { enabled: soundOn, toggle: toggleSound } = useSound()
const colorMode = useColorMode()
const close = () => shell.closeMobile()

interface NavLink { label: string; to: string; active: boolean }
interface NavData { active: boolean; status?: string; count?: number; children?: NavLink[] }
type NavItem = WlSidebarItem<NavData> & { icon: string; to: string }

// разделы видны всем — гостя закрытый раздел зовёт зарегистрироваться (AuthGate); пользователи — администратору.
// У вошедшего «Рецепты» раскрыты: все, свои и избранные (?scope=…) — новые подразделы (подборки) встают сюда же
const route = useRoute()
const recipes = computed<NavItem>(() => {
  const scope = route.path === '/recipes' ? route.query.scope ?? 'all' : null
  const sub = (label: string, value: string): NavLink => ({
    label,
    to: value === 'all' ? '/recipes' : `/recipes?scope=${value}`,
    active: scope === value,
  })
  return {
    key: 'recipes',
    label: 'Рецепты',
    icon: 'i-lucide-book-open',
    to: '/recipes',
    data: auth.user
      ? { active: route.path.startsWith('/recipes'), children: [sub('Все рецепты', 'all'), sub('Мои рецепты', 'mine'), sub('Избранное', 'favorites')] }
      : { active: route.path.startsWith('/recipes') },
  }
})
// «Варка» ведёт прямо на идущую партию: через главную вышел бы лишний круг с перерисовкой страницы
const { brew: current, refresh: refreshCurrent } = useCurrentBrew()
const changed = useBrewChanged()
if (import.meta.client) watch([() => route.path, changed], () => { if (auth.user) refreshCurrent() })
// уведомления — вошедшему, с числом непрочитанных: при входе, переходах, возвращении на вкладку и раз в минуту
const notices = useNotifications()
const visibility = useDocumentVisibility()
if (import.meta.client) watch([() => auth.user?.id, () => route.path, visibility], () => notices.refresh(), { immediate: true })
useIntervalFn(() => { if (visibility.value === 'visible') notices.refresh() }, 60_000)

const groups = computed<WlSidebarGroup<NavItem>[]>(() => [{
  id: 'main',
  items: [
    // страница партии — это и есть «Варка»; «Мои варки» — только список. Метка — только когда пивоварня варит:
    // состояние самой пивоварни — у оборудования и на странице партии
    {
      key: 'brew',
      label: 'Варка',
      icon: 'i-lucide-flame',
      to: current.value ? `/brews/${current.value.id}` : '/',
      data: { active: route.path === '/' || /^\/brews\/[^/]+$/.test(route.path), status: auth.user && brewery.phase.running ? 'идёт варка' : undefined },
    },
    // журнал варок — и с пивоварни, и без неё
    ...(auth.user ? [{ key: 'brews', label: 'Мои варки', icon: 'i-lucide-notebook-pen', to: '/brews', data: { active: route.path === '/brews' } }] : []),
    // на чём варит пивовар: рецепт партии считается под него, подключённая пивоварня — связь и калибровка
    ...(auth.user ? [{ key: 'equipment', label: 'Оборудование', icon: 'i-lucide-cooking-pot', to: '/equipment', data: { active: route.path.startsWith('/equipment') } }] : []),
    recipes.value,
    ...(auth.user ? [{ key: 'notifications', label: 'Уведомления', icon: 'i-lucide-bell', to: '/notifications', data: { active: route.path === '/notifications', count: notices.unread.value || undefined } }] : []),
    ...(auth.isAdmin ? [{ key: 'users', label: 'Пользователи', icon: 'i-lucide-users', to: '/admin/users', data: { active: route.path.startsWith('/admin/users') } }] : []),
  ],
}])

const drawer = useAuthDrawer()
function login() {
  close()
  drawer.show('login')
}

const THEMES = [
  { value: 'system', label: 'как в системе', icon: 'i-lucide-monitor' },
  { value: 'light', label: 'светлая', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'тёмная', icon: 'i-lucide-moon' },
]
const theme = computed(() => THEMES.find(t => t.value === colorMode.preference) ?? THEMES[0]!)
const themeChoices = computed<WlMenuItem[]>(() => THEMES.map(t => ({
  key: `theme-${t.value}`,
  label: t.label[0]!.toUpperCase() + t.label.slice(1),
  icon: t.icon,
  type: 'radio',
  group: 'theme',
  checked: colorMode.preference === t.value,
  command: () => { colorMode.preference = t.value },
})))
const themeItems = computed<WlMenuItem[]>(() => [{ header: 'Тема' }, ...themeChoices.value])

// всё личное и редкое — в меню аккаунта, внизу панели одна строка: кто вы → страница и настройки → звук и тема → выход
const userItems = computed<WlMenuItem[]>(() => [
  { header: auth.user?.name ?? auth.user?.email },
  ...(auth.user?.name ? [{ key: 'me', label: 'Моя страница', icon: 'i-lucide-user', to: brewerPath(auth.user.name), command: close }] : []),
  { key: 'settings', label: 'Настройки', icon: 'i-lucide-settings', to: '/settings', command: close },
  { separator: true },
  {
    key: 'sound',
    label: soundOn.value ? 'Звук включён' : 'Звук выключен',
    icon: soundOn.value ? 'i-lucide-bell-ring' : 'i-lucide-bell-off',
    type: 'checkbox',
    checked: soundOn.value,
    onCheckedChange: () => toggleSound(),
  },
  { key: 'theme', label: `Тема: ${theme.value.label}`, icon: theme.value.icon, items: themeChoices.value },
  { separator: true },
  { key: 'logout', label: 'Выйти', icon: 'i-lucide-log-out', command: () => auth.logout() },
])
</script>

<template>
  <WlSidebar
    class="app-sidebar"
    :groups="groups"
    :pinned="!shell.collapsed.value"
    :expand-on-hover="false"
    pin-label="Развернуть меню"
    unpin-label="Свернуть меню"
    aria-label="Разделы"
    :pt="{ pinButton: { class: 'max-nav:hidden' } }"
    :mobile-open="shell.mobileOpen.value"
    @update:pinned="v => shell.setCollapsed(!v)"
    @update:mobile-open="v => shell.mobileOpen.value = v"
  >
    <template #brand-mark>
      <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
        <Icon name="i-lucide-beer" class="size-5" />
      </span>
    </template>
    <template #brand>
      <span class="font-display text-xl font-semibold">Hoplab</span>
    </template>

    <template #item="{ item, expanded }">
      <WlNavItem :label="item.label" :to="item.to" :active="item.data!.active && !item.data!.children" :collapsed="!expanded" @click="close">
        <template #icon><Icon :name="item.icon" class="size-5.5" /></template>
        <template v-if="item.data!.status" #badge><span class="text-primary">{{ item.data!.status }}</span></template>
        <template v-else-if="item.data!.count" #badge>{{ item.data!.count > 99 ? '99+' : item.data!.count }}</template>
      </WlNavItem>
      <div v-if="expanded && item.data!.children" class="ms-5 flex flex-col gap-0.5 border-s border-default ps-2">
        <WlNavItem v-for="c in item.data!.children" :key="c.to" :label="c.label" :to="c.to" :active="c.active" size="sm" @click="close" />
      </div>
    </template>

    <template #footer="{ expanded }">
      <WlMenu v-if="auth.user" popup :items="userItems" placement="top" align="start" aria-label="Аккаунт">
        <template #trigger="{ toggle, attrs }">
          <button
            v-bind="attrs"
            type="button"
            class="flex items-center gap-2.5 rounded-lg px-2 py-2 text-start text-base hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
            :class="expanded ? 'w-full' : 'w-12 justify-center'"
            aria-label="Аккаунт"
            @click="toggle"
          >
            <UserAvatar :user="auth.user" class="size-8" />
            <template v-if="expanded">
              <span class="min-w-0 flex-1 truncate font-medium">{{ auth.user.name ?? auth.user.email }}</span>
              <Icon name="i-lucide-chevrons-up-down" class="size-4 shrink-0 text-dimmed" />
            </template>
          </button>
        </template>
      </WlMenu>
      <!-- свёрнутое меню — 72 px, а его содержимое шириной развёрнутого: кнопки — в колонку шириной 48 px слева -->
      <div v-else class="flex items-center gap-1" :class="expanded ? 'w-full' : 'w-12 flex-col'">
        <WlButton v-if="expanded" variant="soft" size="lg" block class="flex-1" @click="login">
          <template #icon><Icon name="i-lucide-log-in" class="size-5" /></template>
          Войти
        </WlButton>
        <WlIconButton v-else icon="i-lucide-log-in" variant="soft" tone="accent" aria-label="Войти" @click="login" />
        <WlMenu popup :items="themeItems" placement="top" align="end" aria-label="Тема">
          <template #trigger="{ toggle, attrs }">
            <WlIconButton v-bind="attrs" :icon="theme.icon" :aria-label="`Тема: ${theme.label}`" @click="toggle" />
          </template>
        </WlMenu>
      </div>
    </template>
  </WlSidebar>
</template>
