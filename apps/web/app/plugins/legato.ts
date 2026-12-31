import type { Component } from 'vue'
import { WlConfig, WlConfirmationService, WlToastService, wlLocaleRu } from 'legato-ui'
import { Icon, NuxtLink } from '#components'
import { LEGATO_THEMES } from '~/utils/legato'

/** Legato UI (docs/design/legato-migration.md): русские подписи, ссылки через NuxtLink, иконки Lucide, тосты
 *  и подтверждения (WlToast и WlConfirmDialog — в app.vue). Плагин ставится в каждое приложение Vue — на сервере
 *  это своё приложение на каждый запрос, так что очереди тостов у разных запросов не смешиваются.
 *
 *  Тема: data-wl-theme на <html> следует переключателю темы (useColorMode, @nuxtjs/color-mode). Сервер не знает
 *  выбора (он в localStorage) и отдаёт светлую — до первой отрисовки её поправляет скрипт из
 *  server/plugins/legato-theme.ts. Пока страница оживает, colorMode ещё «unknown» — атрибут остаётся тем, что
 *  поставил скрипт: иначе тёмная тема мигнула бы светлой. */
export default defineNuxtPlugin({
  name: 'legato',
  setup(nuxtApp) {
    nuxtApp.vueApp
      .use(WlConfig, { locale: wlLocaleRu, linkComponent: NuxtLink, icons: lucideIcons(Icon) })
      .use(WlToastService)
      .use(WlConfirmationService)

    const colorMode = useColorMode()
    const initial = import.meta.client ? document.documentElement.getAttribute('data-wl-theme') : null
    const theme = computed(() => {
      if (colorMode.unknown) return initial ?? LEGATO_THEMES.light
      return colorMode.value === 'dark' ? LEGATO_THEMES.dark : LEGATO_THEMES.light
    })
    useHead({ htmlAttrs: { 'data-wl-theme': theme } })
  },
})

/** Иконки для пропсов Legato (icon у WlIconButton, WlEmpty, WlNavItem, пунктов WlMenu…): любое имя i-lucide-* —
 *  компонент Icon из @nuxt/icon, тот же, что и в разметке. Legato рисует его со своими width/height и data-icon. */
function lucideIcons(icon: Component): Readonly<Record<string, Component>> {
  const lucide = markRaw(defineComponent({
    name: 'WlLucideIcon',
    inheritAttrs: false,
    setup(_, { attrs }) {
      return () => h(icon, {
        'name': String(attrs['data-icon']),
        'size': attrs.width as string | undefined,
        'class': attrs.class,
        'aria-hidden': attrs['aria-hidden'],
        'aria-label': attrs['aria-label'],
        'role': attrs.role,
        'data-wl': 'icon',
      })
    },
  }))
  // WlConfig хранит настройки в reactive: markRaw — чтобы Vue не заворачивал Proxy и компонент в свои прокси
  return markRaw(new Proxy({} as Record<string, Component>, {
    get: (target, key) => (typeof key === 'string' && key.startsWith('i-lucide-') ? lucide : Reflect.get(target, key)),
  }))
}
