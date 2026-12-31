import tailwindcss from '@tailwindcss/vite'

// иконки, имена которых собираются динамически (сканер их не видит), и запасные —
// всё в клиентском бандле, чтобы интерфейс работал без интернета. Иконки — Lucide через @nuxt/icon (<Icon>);
// компоненты Legato получают их по имени i-lucide-* через WlConfig.icons (plugins/legato.ts)
const ICONS = [
  'hop', 'wheat', 'flame', 'book-open', 'settings', 'beer', 'wifi', 'wifi-off', 'bell', 'bell-ring', 'bell-off',
  'thermometer', 'timer', 'play', 'pause', 'power', 'droplets', 'waves', 'sliders-horizontal', 'circle-check',
  'circle-dot', 'circle', 'triangle-alert', 'history', 'upload', 'save', 'trash-2', 'copy', 'arrow-up', 'arrow-down',
  'plus', 'x', 'clock', 'activity', 'gauge', 'info', 'zap', 'flag', 'cloud-upload', 'file-plus', 'refresh-cw',
  'package-open', 'hand', 'chart-line', 'scroll-text', 'server', 'plug', 'hourglass', 'ellipsis-vertical', 'pencil',
  'check', 'thermometer-sun', 'circle-pause', 'circle-play', 'square',
  'leaf', 'sparkles', 'flask-conical', 'wrench', 'list-plus', 'send',
  'bean', 'candy', 'beaker', 'droplet', 'microscope', 'thermometer-snowflake', 'notebook-pen', 'tag', 'search-x',
  'arrow-up-down', 'calculator', 'bookmark', 'bookmark-check', 'chevrons-up-down', 'user', 'thumbs-up', 'thumbs-down', 'message-circle', 'reply',
  'circle-user', 'log-out', 'log-in', 'mail-check', 'mail-warning', 'link-2-off', 'globe', 'lock', 'lock-keyhole',
  'eye-off', 'shield', 'users', 'camera', 'calendar', 'cooking-pot', 'star',
  // виды оборудования (utils/equipment.ts: equipmentIcon) — сканер не смотрит в utils, без них окно «Добавить
  // оборудование» шло за значками на сервер и получало 404
  'cylinder', 'box', 'snowflake', 'refrigerator', 'heater', 'radio', 'test-tube', 'pipette', 'weight', 'magnet',
  'flask-round', 'barrel', 'fire-extinguisher', 'container', 'filter', 'bottle-wine',
  // служебные: стрелки, меню, тема, загрузка
  'arrow-left', 'arrow-right', 'arrow-up-right', 'check', 'chevron-down', 'chevron-left', 'chevron-right', 'chevron-up',
  'chevrons-left', 'chevrons-right', 'circle-alert', 'circle-x', 'copy-check', 'ellipsis', 'eye', 'eye-off',
  'grip-vertical', 'loader-circle', 'menu', 'minus', 'monitor', 'moon', 'panel-left-close', 'panel-left-open',
  'rotate-ccw', 'search', 'sun', 'lightbulb',
].map(n => `lucide:${n}`)

export default defineNuxtConfig({
  // интерфейс — Legato UI (plugins/legato.ts, docs/design/legato-migration.md); раскладка — Tailwind 4 (vite ниже);
  // иконки Lucide — @nuxt/icon, шрифты — @nuxt/fonts, светлая/тёмная — @nuxtjs/color-mode
  modules: ['@nuxt/eslint', '@nuxt/icon', '@nuxt/fonts', '@nuxtjs/color-mode', '@pinia/nuxt', '@vueuse/nuxt', 'nuxt-open-fetch'],
  // публичное — каталог и рецепт — рендерится на сервере (превью ссылок, поиск); личное — SPA (routeRules)
  ssr: true,
  devtools: { enabled: false },
  app: {
    head: {
      title: 'Hoplab',
      // тема Legato: светлая по умолчанию, до первой отрисовки её поправляет скрипт (server/plugins/legato-theme.ts),
      // дальше — plugins/legato.ts по переключателю темы
      htmlAttrs: { 'lang': 'ru', 'data-wl-theme': 'legato', 'data-wl-brand': 'hoplab' },
      meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' }],
      link: [{ rel: 'icon', type: 'image/png', href: '/icon-192.png' }],
    },
  },
  css: ['~/assets/css/main.css', 'uplot/dist/uPlot.min.css'],
  // тема: выбор хранится в localStorage (nuxt-color-mode), класс .dark — для варианта dark: Tailwind, data-wl-theme — для Legato
  colorMode: { classSuffix: '', disableTransition: true },
  runtimeConfig: {
    // куда сервер Nuxt проксирует /api (server/routes/api/[...].ts) — NUXT_API_SERVER
    apiServer: 'http://127.0.0.1:8000',
    // перед Nuxt свой прокси (nginx), и его X-Forwarded-* можно передать сервису — NUXT_TRUST_PROXY=1
    trustProxy: false,
    // адрес сервиса для браузера (NUXT_PUBLIC_API_BASE); пусто — /api того же сайта, что отдал страницу
    public: { apiBase: '' },
  },
  routeRules: {
    '/': { ssr: false },
    '/settings': { ssr: false },
    '/settings/**': { ssr: false },
    '/settings/brewery': { redirect: '/equipment' },          // старая вкладка настроек — закладки и ссылки
    '/equipment': { ssr: false },
    '/equipment/**': { ssr: false },
    '/notifications': { ssr: false },
    '/brews': { ssr: false },
    '/brews/**': { ssr: false },
    '/admin/**': { ssr: false },
    '/recipes/new': { ssr: false },
    '/recipes/*/edit': { ssr: false },
    '/verify': { ssr: false },
    '/reset': { ssr: false },
  },
  compatibilityDate: '2025-07-15',
  // Tailwind 4 — плагином Vite, как в его инструкции для Nuxt; сам CSS — assets/css/main.css
  vite: { plugins: [tailwindcss()] },
  // модульные тесты утилит (vitest.config.ts) — тоже под nuxt typecheck
  typescript: {
    appTsConfig: { include: ['../test/unit/**/*'] },
  },
  // стиль кода — ESLint (eslint.config.mjs): без точек с запятой, одинарные кавычки, 2 пробела
  eslint: {
    config: {
      stylistic: { semi: false, quotes: 'single', indent: 2, commaDangle: 'always-multiline', braceStyle: '1tbs' },
    },
  },
  // шрифты из CSS (assets/css/main.css) @nuxt/fonts скачивает при сборке и раздаёт сам — с кириллицей и нужными весами
  fonts: {
    defaults: { weights: [400, 500, 600, 700], subsets: ['cyrillic-ext', 'cyrillic', 'latin-ext', 'latin'] },
    families: [{ name: 'Fira Sans' }, { name: 'Fira Sans Extra Condensed' }, { name: 'Literata' }],
  },
  icon: {
    cssLayer: 'base',
    clientBundle: { scan: true, icons: ICONS, sizeLimitKb: 512 },
  },
  // типизированный клиент сервиса: $api и useApi по OpenAPI-схеме (openapi.json, pnpm api:types);
  // сам клиент — plugins/api.ts: адрес сервиса, cookie входа, истёкшая сессия
  openFetch: {
    clients: { api: { schema: 'openapi.json' } },
    disableNuxtPlugin: true,
    disableNitroPlugin: true,
  },
})
