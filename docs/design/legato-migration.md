# Интерфейс на Legato UI

Как устроен интерфейс `apps/web` на [Legato UI](https://legato-ui.ru/ru/docs/) (пакет `legato-ui`, Vue 3, компоненты `Wl*`, токены `--wl-*`): подключение, каркас, формы, окна, стили и токены, подводные камни и что предложить автору библиотеки. Интерфейс переехал на Legato с Nuxt UI 4 по страницам; 31.12.2026 Nuxt UI убран целиком (решение — [decisions.md](../decisions.md), «Интерфейс на Legato UI»). Нашли подводный камень или обошли недостаток библиотеки — допишите сюда.

Версия — **legato-ui 1.7.0**. Пакету в `node_modules` (типы `dist/*.d.ts`, `dist/manifest.json` — пропсы, слоты и события всех компонентов) верить больше, чем памяти и сайту.

## Коротко: как устроено

| Что | Где | Как |
|---|---|---|
| Подключение | `app/plugins/legato.ts` | `WlConfig` (русская локаль `wlLocaleRu`, ссылки — `NuxtLink`, иконки Lucide), `WlToastService`, `WlConfirmationService`; плагин ставится в каждое приложение Vue — на сервере это своё приложение на запрос. Модуля Nuxt у Legato нет, компоненты импортируются явно: `import { WlButton } from 'legato-ui'` |
| Общие окна | `app/app.vue` | `WlToast`, `AppConfirm` (подтверждения), `AuthDrawer` (вход); провайдер-обёртка (как `UApp`) не нужна — подсказки, меню и окна Legato работают сами |
| Стили | `app/assets/css/main.css`, `legato/components.css` | порядок слоёв `theme, base, wl, components, utilities`; стили Legato — только используемых компонентов; темы `legato` и `legato-dark` + бренд `legato/hoplab*.css`; размеры для 40+ и поправки — свои слои `wl.tokens` / `wl.app` |
| Раскладка и цвета | Tailwind 4 (`@tailwindcss/vite` в `nuxt.config.ts`) | утилиты раскладки; цвета утилит (`text-muted`, `bg-elevated`, `text-primary`…) — токены темы Legato (`@theme inline` в `main.css`); вариант `dark:` — по классу `.dark` |
| Тема | `server/plugins/legato-theme.ts`, `plugins/legato.ts` | `<html data-wl-theme="legato|legato-dark" data-wl-brand="hoplab">`; скрипт в `<head>` ставит тему до отрисовки, дальше — по `useColorMode()` |
| Палитра | `assets/css/legato/hoplab*.theme.json` → `pnpm theme` | `createWlTheme` (режим delta) поверх светлой и тёмной Legato; тест `test/unit/theme.test.ts` |
| Каркас | `components/app/Shell.vue`, `AppSidebar.vue`, `components/page/*` | `AppShell` (меню + страница во всю высоту), `PagePanel` / `PageNavbar` / `PageToolbar` / `PageSidebarToggle` |
| Иконки | `@nuxt/icon` | `<Icon name="i-lucide-…">` в разметке; в пропсах Legato (`icon="i-lucide-…"`) — через `WlConfig.icons` |
| Тосты | `useWlToast()` | `useCommand` / `useErrorToast` — на нём |
| Подтверждения | `useConfirm()` | `await confirm({ title, … })`, внутри — сервис Legato; окно — `AppConfirm` |
| Формы | `WlField` + `useFormCheck()` | образец — `components/equipment/EquipmentModal.vue` |
| Числа | `AppNumberInput` | пустое значение — `null` |

## Что чем делается

Соответствие компонентов, по которому переводили страницы (слева — что было в Nuxt UI), и отличия Legato, которые надо помнить. Цвет статуса из утилит (`batchStatus` и т. п.: `primary`, `error`…) → tone Legato: `toneOf(color)` из `utils/legato.ts` (`primary` → `accent`, `error` → `danger`, `neutral`, `info`, `success`, `warning` — как есть).

| Было (Nuxt UI) | Legato / своё | Отличия и как пользоваться |
|---|---|---|
| `UApp` | `WlConfig` в `plugins/legato.ts`, `WlToast` + `AppConfirm` в `app.vue` | Обёртки вокруг приложения нет. |
| `UDashboardGroup` | `AppShell` | В `layouts/default.vue`. Ширина меню не меняется мышью: 256 px / 72 px свёрнутое. |
| `UDashboardSidebar` | `AppSidebar` (на `WlSidebar`) | Одно на приложение. |
| `UDashboardPanel` | `PagePanel` | Слоты `header` / `body` / `footer` / default. Тело прокручивается само, с отступами `p-4 sm:p-6` и `gap-4 sm:gap-6`. |
| `UDashboardNavbar` | `PageNavbar` | Слоты `leading`, `title`, `trailing`, `left`, `right`, default (центр, только ≥ lg), `toggle`; проп `title`, `:toggle="false"` — без кнопки меню. Кнопка меню на телефоне — сама. |
| `UDashboardToolbar` | `PageToolbar` | Слоты `left`, `right`, default. |
| `UDashboardSidebarCollapse` | `PageSidebarToggle` | В `#leading` шапки. Только на ширине ≥ 900 px. |
| `UNavigationMenu` | `AppSidebar` / `WlNavigationMenu` / `WlNavItem` | Вертикальное меню разделов — `AppSidebar` (подпункты — в слоте `item` у `WlSidebar`). Горизонтальное — `WlNavigationMenu` (`items` с `label`, `to`/`href`; один уровень). Вкладки, которым нужна точная активность, — своими ссылками (см. «Подводные камни»). |
| `UButton` | `WlButton`; только значок — `WlIconButton` | Текст — в слоте; значок — `<template #icon><Icon name="…" class="size-5" /></template>`, справа — `icon-position="end"` (значок один). `variant`: `primary` · `secondary` (обводка, по умолчанию) · `ghost` · `soft` · `link`; `tone`: `accent` · `success` · `danger` · …. `size`: `xs` `sm` `md` `lg` (44 / 52 px у нас). `block`, `loading`, `disabled`, `type`, `to`, `href` — есть. `WlIconButton`: `icon="i-lucide-…"`, `aria-label` обязателен; `variant`: `ghost` (по умолчанию) · `secondary` · `soft`; `size`: `md` · `sm`. Подпись только на широком экране — `<span class="hidden sm:inline">` + `aria-label`. |
| `UIcon` | `<Icon>` из `@nuxt/icon` | `<Icon name="i-lucide-hop" class="size-5" />`. |
| `UCard` | `WlCard` | Шапка — слот `title` (`header` у Legato — картинка во всю ширину без отступов); `footer`. Отступы — токенами (у нас 20 px), без отступов — `:pt="{ content: { class: 'p-0' } }"`. Фон — «приподнятая» поверхность темы, текст — основной цвет, в сетке сжимается (`min-width: 0`) — всё в `@layer wl.app`. Всё, что в слоте `title`, наследует узкий заголовочный шрифт: кнопкам шрифт интерфейса возвращает общее правило, а описанию под заголовком — `font-sans font-normal` у абзаца. |
| `UBadge` | `WlTag` (метка), `WlBadge` (счётчик, точка), `WlPill` (статус с точкой) | Текст — в слоте; `tone`; `size="sm"` / `"lg"` — меняет отступы, но не шрифт (14 px у нас токеном). |
| `UAlert` | `WlAlert` | `tone` (`info` по умолчанию), `title` — проп, текст — слот default, кнопки — слот `action`, `closable` + событие `close`. Значок ставит сам по `tone`. |
| `UEmpty` | `WlEmpty` | `icon` (через реестр), `title`, `description`; кнопки — слот `action`, своё содержимое — default, свой значок — слот `icon`. Пунктирная рамка Legato снята в `@layer wl.app`. |
| `USkeleton` | `WlSkeleton` | Размер — пропсами `width` / `height` (`height="12rem"`), не классами; `preset="text"` + `lines`. |
| `UProgress` | `WlProgress` | `value` 0…100 (или `max`), `tone`, `indeterminate`, `thin`, `show-value`; подпись — `aria-label`. Во всю ширину (токен `--wl-progress-max-width: none`). |
| `USeparator` | `WlDivider` | С текстом — слот default; `orientation`. |
| `ULink` | `NuxtLink` или `WlLink` | `WlLink` — с `tone`; ссылки идут через `NuxtLink` (`WlConfig.linkComponent`). |
| `UTooltip` | `WlTooltip` или директива `WlTooltipDirective` | `content`; оборачивает элемент слотом default. |
| `UPopover` | `WlPopover` | Кнопка — слот `trigger` (`{ toggle, attrs }` — `v-bind="attrs"` на кнопку: `aria-expanded`, `aria-haspopup`), `trigger="click"`, `placement` / `align`; содержимое — default. Кнопку, переданную снаружи, — тоже с `attrs` (образец — `brew/GravityField.vue` + `brew/day/GravityHelper.vue`). |
| `UDropdownMenu` | `WlMenu popup` | Слот `trigger` (`{ toggle, attrs }`), `items` — плоский список: `{ separator: true }` между группами, `{ header: '…' }` — подпись, `command` — действие, `danger: true`, вложенные — `items`, `type: 'checkbox'`/`'radio'` + `checked` + `onCheckedChange`/`command`; `to` — ссылка. `placement="top" align="end"`. Образцы — `AppSidebar.vue`, `recipe/view/Actions.vue`. |
| `UModal` | `WlDialog` | `v-model:visible`; `header`; описание — первый абзац в содержимом (своего поля нет); содержимое — default, кнопки — `footer` (справа, своих обёрток не нужно); своя разметка целиком — default + `:closable="false"`. Ширина — `width="40rem"` (по умолчанию 420 px), на телефоне во весь экран — `fullscreen="mobile"`; закрытие кликом по фону — `dismissible`. Образцы — `brew/StartModal.vue`, `equipment/EquipmentModal.vue`, `recipe/PhotoViewer.vue`. |
| `USlideover` | `WlDrawer` | `v-model:visible`, `header`, `position` (`right` по умолчанию, `left`, `bottom`…), `size` / `width`, слоты default / `footer`. Текст содержимого — 16 px (токен), своих обёрток `text-base` не нужно. |
| `UTabs` | `WlTabs` или `WlSegmented` | `WlTabs`: `items` с `key` и `label`, содержимое — слот `panel` (`{ item }`), `v-model` — `key`. Переключатель без панелей — `WlSegmented` (`options` `{ label, value }`). |
| `UCollapsible` | `WlAccordion` или `<details>` | Один раскрывающийся блок — `<details>`/`<summary>` с классами Tailwind; несколько — `WlAccordion`. |
| `UForm` | `<form>` + `useFormCheck()` | См. «Формы». |
| `UFormField` | `WlField` | `label`, `required`; подсказка — `hint` (через `check.hint(…)`, см. «Формы»), ошибка — `error`; единица — `unit` у `AppNumberInput` или текст в подписи. Связь с полем — слот: `<WlField v-slot="field">` → у поля `:id="field.inputId" :aria-describedby="field.ariaDescribedby" :invalid="field.invalid"`. |
| `UFieldGroup` | `WlFieldGroup` | Кнопки и поля — прямо в default (рамки склеиваются); `prefix` / `suffix` — подписи-«приставки» с рамкой. |
| `UInput` | `WlInput` | Значок — слот `prefix`, справа — `suffix`; `size`: `sm` `md` `lg`; `clearable`, `loading`, `show-count`. Атрибуты (`maxlength`, `autofocus`, `id`, `aria-*`, `@blur`) уходят на `<input>`, `class` — на обёртку. Модель — строка. Занимает всю ширину колонки (токен `--wl-dimension-control-max-width: none`). |
| `UInputNumber` | `AppNumberInput` | `v-model` — `number | null`, `min`, `max`, `step`, `digits`, `unit`, `placeholder`, `size`; `:controls="false"` — без «−»/«+» (строки таблиц, замеры), `fixed` — знаков после запятой не меньше («1,050»), `required` — пустым не бывает, событие `commit` — ввод закончен. **Модель меняется только по `commit` (ушли из поля или Enter — в пределах и округлённое) и по стрелкам / «−» «+»**, а не на каждый символ — как у `UInputNumber`: недонабранное «2» вместо «20» не уходит в автозапись и команды; значение снаружи не перебивает текст, который человек правит (`composables/useNumberField.ts`, тест `numberInput.test.ts`). Округление одно для показа и значения — по десятичной записи, половина от нуля (−0,15 → −0,2). `WlNumberInput` не брать — см. «Чего нет в Legato». |
| `UTextarea` | `WlTextarea` | `auto-resize`, `max-rows`, `rows`; `size`: `sm` · `md`. |
| `USelect` | `WlSelect` | `options` + `option-label="label" option-value="value"` (без них моделью станет весь объект); пустое значение — `null`; `placeholder`, `size`, `clearable`; свой вид пункта — слот `option`, выбранного — `value`; группы — `option-group-label` / `option-group-children`. Занимает всю ширину колонки. |
| `USelectMenu` | `WlSelect filter` или `WlAutocomplete` | Описание под пунктом — слот `option`. |
| `URadioGroup` | `WlRadioGroup` | `options` + `option-label` / `option-value`; карточки — своя разметка в слоте `option` (`{ option, checked }`); `legend` или `aria-label`. |
| `USwitch` | `WlSwitch` | Текст — в слоте default; `size`: `sm` · `md`. |
| `USlider` | `WlSlider` | `min`, `max`, `step`, `range`, `marks`, `zones`; конец перетаскивания — `@change` нативного `input type=range` (своего события нет). Вид — токены `--wl-slider-*` или `pt`. |
| `UError` | своя разметка в `error.vue` | `WlEmpty` (код ошибки — в слоте `icon`, заголовок и текст — в default) + `WlButton` «В каталог рецептов» (`clearError`). Каркаса на странице ошибки нет. |

## Каркас страницы

```vue
<PagePanel id="equipment">
  <template #header>
    <PageNavbar title="Оборудование">
      <template #leading><PageSidebarToggle /></template>   <!-- или кнопка «назад» -->
      <template #right><WlButton variant="primary">…</WlButton></template>
    </PageNavbar>
  </template>
  <template #body>…</template>
</PagePanel>
```

Кнопка «назад» — `<WlIconButton icon="i-lucide-arrow-left" to="/recipes" aria-label="…" />`. Тело прокручивается внутри панели (каркас во всю высоту окна) — `sticky top-0` в теле и якоря `#comments` работают относительно него. Свёрнутость меню — `useAppShell()` (`collapsed`, `setCollapsed`, `mobileOpen`, `closeMobile`); cookie `hoplab-sidebar` пишется только вошедшему. «Телефон» — ширина до 900 px, как у `WlSidebar`: вариант Tailwind `nav:` / `max-nav:` (`--breakpoint-nav: 901px` — в пикселях, как медиазапрос Legato).

## Иконки

Иконки — Lucide через `@nuxt/icon` (`<Icon>`). Почему не `WlIcon` со своими SVG: в наборе Legato ~140 общих значков — нет хмеля, бокала, колоса, котла, термометров и половины того, что нужно пивовару. `@nuxt/icon` работает при SSR и собирает в клиентский бандл только используемые иконки (`icon.clientBundle` в `nuxt.config.ts`: сканер + список `ICONS` для имён, собранных динамически), без запросов в сеть.

Компонентам Legato, которые принимают иконку пропсом (`WlIconButton`, `WlEmpty`, `WlNavItem`, `WlTag`, пункты `WlMenu`), имя `i-lucide-…` передаётся как есть: `WlConfig.icons` в `plugins/legato.ts` отдаёт на любое такое имя компонент-переходник к `<Icon>`. Имя, собранное в коде (`equipmentIcon(kind)`, `additionView(m).icon`), должно быть в `ICONS`. У `WlButton` пропа иконки нет — только слот `#icon`.

## Формы

`useFormCheck(state, validate)` (`composables/useFormCheck.ts`, тест `test/unit/formCheck.test.ts`): проверки проекта (`checkEmail`, `checkNick`, `checkNewPassword` в `useAuthForm.ts`) отдают `FieldError[]` — `{ name, message }`.

```vue
<script setup lang="ts">
const check = useFormCheck(() => ({ name: name.value }), s => (s.name.trim() ? [] : [{ name: 'name', message: 'Введите название' }]))
watch(open, on => on && check.reset())          // окно открыли заново — ошибки спрятаны до касания
</script>

<template>
  <form novalidate @submit.prevent="check.submit(save)">
    <WlField v-slot="field" label="Название" required :hint="check.hint('name', 'Как в каталоге')" :error="check.error('name')">
      <WlInput :id="field.inputId" v-model="name" :invalid="field.invalid" :aria-describedby="field.ariaDescribedby" @blur="check.touch('name')" />
    </WlField>
  </form>
</template>
```

Ошибка поля видна после того, как из него ушли (`touch`), или после попытки отправить (`submit` — показывает все и не зовёт действие, пока есть ошибки). `WlField` показывает подсказку и ошибку одновременно — поэтому подсказку поля с проверкой задают через `check.hint(name, text)`: пока видна ошибка, подсказки нет. Кнопка «Сохранить» снаружи формы — `type="submit" form="id-формы"`. Образец — `components/equipment/EquipmentModal.vue`.

## Тосты и подтверждения

- Тост — `useWlToast()`: `toast.success(title, { detail })`, `.error`, `.warning`, `.info`; кнопка — `{ action: { label, onClick } }` (одна); значок Legato ставит по тону. Звать в `setup`. Обычно хватает `useCommand().exec(action, 'Сохранено')` и `useErrorToast()`. Тосты — вверху справа, под шапкой страницы.
- Подтверждение — `useConfirm()`: `if (await confirm({ title, description, items, confirmLabel, confirmIcon, color }))`. Внутри — `useWlConfirm()`; то, чего в Legato нет (список `items` и значок кнопки), рисует `AppConfirm`. Звать в `setup` компонента (не в обработчике): сервис отменяет вопрос, когда компонент уходит. Подтверждение можно звать из открытого окна или панели — оно встаёт поверх.

## Окна и SSR

- Телепорты Legato при SSR бывают двух видов. `WlDialog`, `WlDrawer`, `WlConfirmDialog` телепортируются только после монтирования: на сервере телепорт выключен, закрытое окно — пустые комментарии на месте. `WlToast` и всплывающие элементы — `WlMenu popup`, `WlPopover`, `WlTooltip`, список `WlSelect` — телепортируются всегда, и на сервере тоже: даже закрытые оставляют в начале `<body>` пару меток телепорта (`<!--teleport start anchor-->…<!--teleport anchor-->`), а на месте компонента — `<!--teleport start--><!--teleport end-->` (на странице рецепта — 7 пар, в каталоге — 14). При оживлении метки в `body` разбираются по порядку компонентов — отсюда правило ниже. `ClientOnly` не нужен.
- **Окна вкладываются друг в друга** (все — Legato): `StartModal` открывает `EquipmentModal`, подтверждение встаёт поверх окна или панели, панель входа (`AuthDrawer`) — поверх открытого `WlDialog` или `WlDrawer`, когда вход истёк (`auth.expired()` по ответу 401): она сверху, поля нажимаются и вводятся; закрыли её — окно под ней на месте. Для этого в `wl.app` маски нижних окон (`.wl-mask[inert]`) на ступень ниже: у Legato маски всех окон одного z-index, выше рисуется то, что позже в DOM, а телепорт панели входа заведён при старте — без правила панель была бы под окном (хотя клики шли бы в неё). Проверено в браузере 31.12.2026 (окно «Партия вылита», панель «Ручной режим»). Страница при истёкшем входе остаётся, но то, что показывается только вошедшему (карточки пивоварни и т. п.), прячется — вместе с открытой в них панелью.
- **`WlToast` и `AppConfirm` стоят в `app.vue` до `NuxtLayout`** — не переставлять. `WlToast` телепортируется в `body` и при SSR; телепорты в `body` при оживлении разбираются по порядку компонентов, а на сервере страница (асинхронный компонент) дописывает свои метки телепортов позже общих окон. Если общие окна стоят после страницы, страница без `await` в `setup` забирает чужие метки — «Hydration node mismatch … at `<WlToast>`». Окна, общие на приложение, — только туда же, до страницы.
- Страницы, которые рендерит сервер (каталог, рецепт), не трогают `window` / `localStorage` при создании. Медиазапросы `WlSidebar` срабатывают в браузере — на сервере меню рисуется «как на компьютере», на телефоне его прячет CSS до оживления.
- Тема: сервер не знает выбора и отдаёт `data-wl-theme="legato"`, скрипт в `<head>` (`wlThemeInitScript` Legato с ключом `nuxt-color-mode`) до первой отрисовки ставит тёмную, если её выбрали. Пока страница оживает (`colorMode.unknown`), плагин не трогает атрибут — тёмная тема не мигает светлой.

## Стили, темы и токены

- **Слои CSS.** Первой строкой `main.css` — `@layer theme, base, wl, components, utilities;`, второй — `@layer wl.reset, wl.tokens, wl.components, wl.app;`. Стили Legato встают внутрь `wl`, то есть между preflight Tailwind (`base`) и утилитами: preflight (`button { background: transparent }` и т. п.) не перебивает компоненты Legato, а утилиты раскладки на компонентах (`class="w-full"`, `flex-1`, `hidden nav:inline-flex`) — перебивают их собственные правила. Порядок подслоёв задан явно: без него первым объявился бы `wl.components` (первый подключённый файл), а токены оказались бы выше компонентов.
- **Стили только используемых компонентов** — `assets/css/legato/components.css`: для каждого компонента `Wl*`, который есть в интерфейсе, — файлы его `styles/components/<имя>.css` со всеми вложенными, в порядке `base.css` и без повторов (правила одного слоя перебивают друг друга по порядку; файлы компонентов Legato подключают общие части в разном порядке, поэтому подключать их «как есть» друг за другом нельзя), плюс `styles/tokens.css`. **Взяли новый компонент — добавьте его файлы туда же, на их место по `base.css`**, иначе он придёт без стилей. Стили компонентов, которых в интерфейсе нет, но которые файлы Legato тянут за собой, убраны, если их правила ничего другого не задевают (`stat-card` — из `card`, `date-picker` — из `select`). Бандл: CSS 477 → 245 КБ (68 → 38 КБ gzip) вместе с уходом Nuxt UI — цифры в «Проверке» ниже.
- **`reset.css` Legato не подключён:** его работу делает preflight Tailwind, а сам он ставит `body { font-size: 14px }`.
- **Цвета утилит** — `@theme inline` в `main.css`, на токенах темы (значения `--wl-*` меняет `data-wl-theme`):

  | Утилиты | Токен |
  |---|---|
  | `text-highlighted`, `text-default` · `text-muted` · `text-dimmed` · `text-toned` | `--wl-text` · `--wl-text-2` · `--wl-text-3` · смесь `--wl-text` и `--wl-text-2` |
  | `text-inverted` | `--wl-bg` |
  | `bg-default` · `bg-elevated`, `bg-muted` · `bg-accented` | `--wl-bg` · `--wl-bg-soft` · `--wl-bg-hover` |
  | `border-default`, `border-muted`, `divide-default`, `ring-default`, `ring-offset-default` · `border-accented` | `--wl-border` · `--wl-border-2` |
  | `bg-`, `ring-`, `outline-`, `border-primary` (и с прозрачностью `/15`) | `--wl-action-primary-bg` (янтарь основной кнопки) |
  | `text-primary` (текст и значки акцентом) | `--wl-text-accent` (тёмный янтарь: 6:1 на светлом фоне, в тёмной теме — светлый янтарь) |
  | `*-success` · `*-warning` · `*-error` · `*-info` (заливки, обводки) | `--wl-success` · `--wl-warn` · `--wl-danger` · `--wl-info-text` |
  | `text-success` · `text-warning` · `text-error` · `text-info` | `--wl-ok-text` · `--wl-warn-text` · `--wl-text-danger` · `--wl-info-text` |

  Янтарь кнопки на светлом фоне даёт 1,9:1 — для текста и значков он не годится, поэтому `text-primary` — тёмный янтарь; текст или значок на заливке `bg-primary` — `text-(--wl-action-primary-text)` (8:1). Свои цвета вида `text-neutral-500` не писать; где утилиты нет — `var(--wl-…)` (`bg-(--wl-border)`). Графики (`chart/Grid.vue`, `RecipeProfile.vue`, `FermentProfile.vue`, `brew/TempChart.vue`, `brew/FermentGraph.vue`) и анимация `call-pulse` берут цвета прямо из `--wl-*`.
- **Палитра** — `assets/css/legato/hoplab.theme.json` (светлая, база `legato`) и `hoplab-dark.theme.json` (тёмная, база `legato-dark`): фон и поверхности — «солод», основное действие — янтарь (`#f0a10a` / `#fbbf24`) с тёмным текстом, ссылки и выделение — тёмный янтарь. После правки — `pnpm --filter @hoplab/web theme`; тест сверяет CSS с конфигом и проверяет контраст пар генератора (все ≥ 4,5:1 для текста).
- **Размеры для 40+** (`@layer wl.tokens` в `main.css`, общие для обеих тем): текст 16 px, подписи 15, мелкий текст 14; кнопки и поля 44 / 52 px; текст внутри компонентов (`--wl-component-*-font-size`, иначе у Legato 11–13,5 px), малые поля и выборы (`--wl-scale-control-sm`, `--wl-select-sm-font-size`) — 14 px; свитчи и метки крупнее; поля и полоса хода — во всю ширину колонки. Шрифты — Fira Sans, заголовки и цифры — Fira Sans Extra Condensed (Legato Sans не подключён).
- **Поправки к компонентам** — `@layer wl.app` (после `wl.components`: перебивают Legato, но не утилиты на компоненте): карточки — на «приподнятой» поверхности, текст основной, `min-width: 0`; кнопки в заголовке карточки — шрифтом интерфейса; заголовок окон крупнее, текст окон — основной; пустое состояние — без пунктирной рамки и крупнее; заблокированные поля — тёплая подложка `--wl-bg-soft` вместо серой; маски нижних окон (`[inert]`) — ниже верхнего окна; тосты — под шапкой; меню (`AppSidebar`) крупнее, а закрытое выезжающее меню на телефоне — `visibility: hidden` (после анимации): иначе его ссылки остаются в порядке Tab и для чтения с экрана.

## Страницы

Все страницы и компоненты — на Legato; `grep -rn '<U[A-Z]\|@nuxt/ui\|--ui-' apps/web/app` пуст.

| Страница | Что внутри |
|---|---|
| `layouts/default.vue`, `components/app/*` | каркас, меню, аккаунт, колокольчик, витрина закрытого раздела, подтверждение, числовое поле |
| `pages/recipes/index.vue` (каталог, SSR), `pages/brewers/[nick].vue` | `recipe/RecipeCard.vue` |
| `pages/recipes/[id]/index.vue` (рецепт, SSR) | `recipe/view/*`, `Section.vue`, `Photos.vue`, `PhotoViewer.vue`, `Description.vue`, `WaterSummary.vue`, `RecipeProfile.vue`, `FermentProfile.vue`, `brew/StartModal.vue` |
| `pages/recipes/new.vue`, `[id]/edit.vue` | `recipe/RecipeEditor.vue`, `StylePicker.vue`, `StyleRanges.vue`, `recipe/editor/*` |
| `pages/index.vue`, `pages/brews/index.vue` | `brew/*.vue` |
| `pages/brews/[id].vue` | `brew/day/*`, `brew/log/*`, `brew/DumpModal.vue`, `brew/ManualSlideover.vue` |
| `pages/equipment/index.vue`, `[id].vue` | `equipment/*` |
| `pages/settings.vue`, `settings/*` | `components/settings/*` |
| `pages/notifications.vue`, `pages/admin/users.vue`, `pages/reset.vue`, `pages/verify.vue` | `components/auth/*` (панель входа) |
| `error.vue`, `app.vue` | страница ошибки, общие окна |

## Подводные камни

- **`WlSelect` без `option-value` отдаёт объект целиком**, а `null` у него — «ничего не выбрано».
- **`WlNumberInput` по умолчанию `min=0`, `max=99`** и не умеет пустое значение — не использовать, есть `AppNumberInput`.
- **Атрибуты у полей Legato делятся:** `class`/`style` — на обёртку, остальное (`id`, `maxlength`, `aria-*`, `@blur`) — на `<input>`. Поэтому `class="w-full"` ставит ширину обёртки, а `:id="field.inputId"` связывает подпись с самим полем.
- **`WlSelect` и `WlInput` занимают всю ширину колонки** — узкое поле задаётся классом ширины (`class="w-28"`) или колонкой сетки.
- **Шрифт в компонентах наследуется** там, где Legato не задал размер: размер текста в кнопках и пунктах задаёт окружение и токены. Всё в слоте `title` у `WlCard` наследует заголовочный шрифт (узкий, жирный) — кнопкам его снимает общее правило в `wl.app`, описанию под заголовком — `font-sans font-normal`.
- **`WlField` показывает подсказку вместе с ошибкой** — подсказка через `check.hint(…)`.
- **`WlSelect` в `WlField` без имени для чтения с экрана:** `<label for>` указывает на `div[role=combobox]`, а `for` у `label` работает только с полями ввода — выбор остаётся безымянным. Каждому `WlSelect` в `WlField` — `:aria-labelledby="field.labelId"` (вне поля — `aria-label`).
- **Обработчик события — функция, а не её вызов:** `@update:model-value="setNumber('setpoint')"` вызывает `setNumber` при каждом событии и выбрасывает возвращённый обработчик — значение никуда не попадает (так было в ручном режиме). Пишите `v-model` или `v => …`.
- **`WlLink` / `WlNavigationMenu` с `to` — активность только из роутера** (без точного совпадения), проп `active` не действует: вкладки настроек — свои ссылки (`pages/settings.vue`).
- **Меню и окна закрываются по Escape и клику вне** — свой `onKeyStroke('Escape')` не нужен; стрелки для листания в `PhotoViewer` — свои.
- **Пункт меню со ссылкой** закрывает меню сам; на телефоне выезжающее меню закрывает `closeMobile()` в `@click` пункта.
- **Мельче 14 px — только подписи осей графиков**; `text-xs` в интерфейсе не используется (аудитория 40+).
- **Таблицы редактора** (засыпь, хмель, «Другое») — одна сетка на таблицу, строки — подсетки (`grid-cols-subgrid`): колонка «Когда» (`auto`) одной ширины во всех строках, выбор в ней — фиксированной ширины (`select-class` у `RecipeEditorWhen`), остальное место — названию.

## Проверка

```sh
pnpm lint && pnpm typecheck && env -u VITEST_MAX_WORKERS pnpm --filter @hoplab/web test
pnpm --filter @hoplab/web build
cd apps/web && PORT=3120 NUXT_API_SERVER=http://127.0.0.1:8000 node .output/server/index.mjs
curl -s http://127.0.0.1:3120/recipes | grep -o '<html[^>]*>'      # data-wl-theme и data-wl-brand — в HTML с сервера
```

Затем Playwright (системный Chrome): гостем — каталог, рецепт, страница пивовара, несуществующий адрес, витрины закрытых разделов, панель входа; страницы за входом — только с подменёнными ответами `/api` (`page.route`), без входа на сайт. Светлая и тёмная тема (`localStorage['nuxt-color-mode']`), ширина 1280 и 390; в консоли — без ошибок и `Hydration … mismatches` (подробности расхождения — только в dev-сборке: «Hydration node mismatch» с цепочкой компонентов); `data-wl-theme` на `domcontentloaded` и после оживления совпадает.

31.12.2026, после ухода Nuxt UI: все экраны (каталог, рецепт, пивовар, 404, витрины, вход, главная, мои варки, страница варки — день, брожение, с пивоварней; «Партия вылита», ручной режим, редактор, оборудование, настройки, уведомления, пользователи) в обеих темах и на обеих ширинах — без ошибок и предупреждений в консоли, тема совпадает. Снимки «до» и «после» совпадают попиксельно, кроме намеренно изменённого (страница ошибки, таблицы редактора, цвета статусов из палитры Legato). Бандл клиента (всё в `.output/public/_nuxt`, gzip -9): CSS 477 → 245 КБ (68 → 38 КБ gzip), JS 1017 → 866 КБ (348 → 302 КБ gzip).

## Чего нет в Legato и чем закрыто

| Нет | Закрыто |
|---|---|
| Модуля и инструкции для Nuxt (SSR, порядок слоёв с Tailwind, тема на сервере) | `plugins/legato.ts`, `server/plugins/legato-theme.ts`, порядок слоёв в `main.css` |
| Каркаса приложения (группа «меню + страницы», шапка страницы со слотами) | `AppShell`, `PagePanel`, `PageNavbar`, `PageToolbar`, `PageSidebarToggle` поверх `WlSidebar` |
| Формы с проверкой | `useFormCheck` + `WlField` |
| Числового поля с пустым значением | `AppNumberInput` (`WlFieldGroup` + `WlInput` + `WlButton`; `controls=false` — одно `WlInput`) |
| Описания и своего содержимого в подтверждении | `AppConfirm` (слоты `WlConfirmDialog`) + `useConfirm` |
| Описания (`description`) у `WlDialog` / `WlDrawer` | абзац в начале содержимого |
| Иконок предметной области | `@nuxt/icon` + `WlConfig.icons` |
| Списка стилей «под используемые компоненты» | `legato/components.css` (собран по `base.css`) |

## Что предложить в Legato UI

Автор Legato UI готов принимать правки. Ниже — находки переезда, по компонентам: что мешает, как обошли у нас, что предлагаем. Наружу (issue, PR) пока ничего не отправлено.

### Подключение, SSR, темы

- **Нет инструкции (или модуля) для Nuxt.** *Мешает:* Nuxt 4 + Tailwind 4, `base.css` как в README — preflight Tailwind (`button { background-color: transparent }`) перебивает `.wl-btn`, если стили Legato попали в сборку раньше Tailwind: слои `wl.*` объявлены первыми и оказываются ниже `base`. *Обошли:* `@layer theme, base, wl, components, utilities;` первой строкой. *Предлагаем:* раздел «Nuxt / Tailwind» с этим порядком слоёв; лучше — модуль `legato-ui/nuxt`: CSS, `WlConfig` с `linkComponent: NuxtLink`, сервисы, скрипт темы в `<head>` и `htmlAttrs`.
- **`reset.css` задаёт `body { font-size: 14px }` и `:focus { outline: none }` для всего документа.** *Мешает:* в приложении со своей базой меняет чужую вёрстку. *Обошли:* не подключаем, его роль играет preflight. *Предлагаем:* размер — токеном и только для `[data-wl-theme]`-области; прямо написать, что с Tailwind сброс не нужен.
- **Скрипт темы (`wlThemeInitScript`) — только в `legato-ui/composables`**, о SSR — одна фраза. *Обошли:* nitro-плагин `render:html` со скриптом, `useHead({ htmlAttrs })`, атрибут не трогаем до оживления. *Предлагаем:* рецепт SSR для Nuxt; экспорт `wlThemeInitScript` и `resolveWlTheme` из корня пакета.
- **`useWlTheme` хранит выбор сам** и не дружит с чужим переключателем (`@nuxtjs/color-mode`). *Обошли:* тот же ключ `localStorage` (`nuxt-color-mode`) для скрипта и `computed` от `useColorMode()`. *Предлагаем:* опция «внешняя модель» (`preference: Ref<'light'|'dark'|'system'>`) без своего хранения.
- **Порядок телепортов при SSR.** *Мешает:* `WlToast` телепортируется в `body` и на сервере (остальные окна — только после монтирования): `<WlToast />` после `<NuxtLayout>` и страница без `await` с `WlDialog` дают «Hydration node mismatch … at `<WlToast>`». *Обошли:* `WlToast` — до страницы. *Предлагаем:* телепортировать и `WlToast` только после монтирования (очередь при SSR пуста); строчка об этом в разделе SSR.
- **Выборочные стили.** *Мешает:* `styles/components/<имя>.css` подключают общие части в разном порядке и с повторами (`button.css`, `dialog.css`, `card.css` — каждый свой набор `core/*.css`), `tokens.css` в них нет, объявление подслоёв `@layer wl.reset, wl.tokens, wl.components` — только в `base.css`: подключённые подряд файлы компонентов меняют порядок правил одного слоя и ставят `wl.tokens` после `wl.components`. *Обошли:* свой `legato/components.css` — нужные файлы в порядке `base.css`, без повторов, плюс явное объявление подслоёв (CSS 245 КБ вместо 477, 38 КБ gzip вместо 68 — вместе с уходом Nuxt UI). *Предлагаем:* самодостаточные файлы компонентов (объявление слоёв в каждом) и генератор/CLI «стили для списка компонентов» в порядке `base.css`; или раздел в документации с таким списком.
- **Таблица `pt` по умолчанию для всех компонентов попадает в бандл** с `WlConfig` (`createWlPt` — классы даже для `WlDatePicker`). *Мешает:* вход вырос на ~125 КБ несжатого при восьми компонентах в каркасе. *Предлагаем:* значения `pt` по умолчанию — внутри компонентов, `WlConfig` — только переопределения.
- **`WlConfig.icons` — только готовый словарь.** *Обошли:* `Proxy` под `markRaw`, чтобы отдать целый набор Lucide через `@nuxt/icon`. *Предлагаем:* `iconResolver: (name) => Component | undefined`.
- **Размеры по умолчанию мелкие и собираются из десятка токенов.** *Мешает:* подписи, подсказки, текст окон и пунктов — 11–13,5 px (`--wl-component-*-font-size` по умолчанию `inherit` с запасными 11–13,5 px); при своей теме `lg` у полей (14,5 px) выходит мельче `md`; крупный интерфейс — это `--wl-dimension-btn-*`, `--wl-font-*-size`, `--wl-dimension-switch-*`, `--wl-scale-control-*`, `--wl-select-sm-font-size`… *Обошли:* полтора десятка токенов в `@layer wl.tokens`. *Предлагаем:* «плотность» темы (`density: comfortable | large`) в `createWlTheme` или готовый `scale-large.css`; шкала `sm < md < lg` от одного базового размера.
- **Мелочи локали и доступности.** `WlNumberInput` без `locale` форматирует как `en`; подписи «−»/«+» — стоит проверить их в `wlLocaleRu` (у нашего поля — свои «Меньше»/«Больше»).

### Каркас и навигация

- **Нет каркаса приложения** — аналога `UDashboardGroup` / `Panel` / `Navbar` (шапка страницы со слотами слева/справа, кнопка меню на телефоне, прокручиваемое тело); `WlPageHeader` — заголовок в потоке страницы. *Обошли:* `AppShell`, `PagePanel`, `PageNavbar`. *Предлагаем:* `WlAppShell` (+ `WlAppHeader`) со связью с `WlSidebar` (`openMobile`, `togglePinned`) через provide.
- **`WlSidebar`: граница «телефона» — жёсткие 900 px.** *Обошли:* свой вариант Tailwind `nav:` = 901 px. *Предлагаем:* проп `mobileBreakpoint` (с `useWlMediaQuery` и классом `is-mobile`).
- **`WlSidebar` не знает вложенных пунктов.** *Обошли:* слот `item` со своим списком `WlNavItem`. *Предлагаем:* `WlSidebarItem.children` (раскрытие, активный родитель, всплывающий список в свёрнутом виде).
- **`WlSidebar`: закрытое выезжающее меню остаётся в порядке Tab** — на телефоне панель только сдвинута за экран (`transform`), ссылки в ней фокусируются и читаются. *Обошли:* `visibility: hidden` закрытой панели в `@media (max-width: 900px)` (с задержкой на время анимации). *Предлагаем:* `inert` или `visibility` у закрытой мобильной панели в самом компоненте.
- **`WlSidebar`: кнопка «закрепить» видна в выезжающем меню на телефоне**, где ничего не делает. *Обошли:* `:pt="{ pinButton: { class: 'max-nav:hidden' } }"`. *Предлагаем:* прятать её в мобильном режиме.
- **`WlSidebar`: содержимое шириной развёрнутого меню и в свёрнутом** — свой подвал уезжает за край. *Обошли:* в свёрнутом виде — колонка 48 px слева. *Предлагаем:* ширина или класс свёрнутого вида в слоте `footer`, пример подвала в документации.
- **`WlNavItem.badge` — 11 px**, размер не токен. *Обошли:* правило в `wl.app` (22 px высота, 14 px текст). *Предлагаем:* токены `--wl-nav-badge-*`.
- **`WlLink` / `WlNavigationMenu`: с `to` активность только из роутера** (без точного совпадения), проп `active` не действует, `exact` нет; у пунктов меню нет `icon`, `pt.link` не знает, какой это пункт. *Мешает:* вкладка «Профиль» (`/settings`) горела бы и на `/settings/notifications`. *Обошли:* вкладки — свои ссылки в виде `WlNavigationMenu`. *Предлагаем:* `active` важнее роутера, `exact`; `icon` у пункта; `pt.link` — функцией от пункта.

### Кнопки и меню

- **`WlButton`: только один значок и только слотом.** *Мешает:* значок слева и справа одновременно не поставить (нужны `icon` и `iconEnd`); каждая кнопка со значком — три строки со слотом, хотя `WlIconButton`, `WlNavItem`, `WlEmpty`, `WlTag`, пункты меню принимают имя иконки. *Предлагаем:* пропсы `icon` и `iconEnd` (имя или компонент), слот — для особых случаев.
- **`WlButton`: типы не пускают `to?: string | undefined`** — кнопку, которая то ссылка, то нет, приходится разветвлять в шаблоне (`v-if` / `v-else`). *Предлагаем:* `to?: RouteLocationRaw | undefined`.
- **`WlButton` в слоте `action` у `WlAlert`: текст не переносится** (кнопка фиксированной высоты, `white-space: nowrap`) и вылезает на телефоне. *Обошли:* `class="h-auto min-h-11 py-2 whitespace-normal"` на кнопке. *Предлагаем:* переносить текст кнопок в `action` (или вариант `wrap`).
- **`WlMenuItem`: значку нельзя задать класс или цвет** — в меню «Добавить» значки видов («Другое», соли) одного цвета, хотя в таблицах они цветные. *Обошли:* никак, значки в меню — цвета текста. *Предлагаем:* `iconClass` / `iconTone` у пункта.

### Поля и формы

- **Поля ограничены 340 px** (`--wl-dimension-control-max-width`): в колонке формы поле не тянется даже с `width: 100%`. *Обошли:* токен `none`. *Предлагаем:* по умолчанию без ограничения.
- **Заблокированные поля — серые** (`light-dark(--wl-gray-100, --wl-gray-800)` в `.wl-input:disabled`, `.wl-textarea`, `.wl-select`): в тёплой теме выпадают из палитры, токена нет. *Обошли:* правило в `wl.app` с `--wl-bg-soft`. *Предлагаем:* токен `--wl-control-disabled-bg` от палитры темы.
- **`WlField` + `WlSelect`: у выбора нет доступного имени.** *Мешает:* `WlField` ставит `<label for="inputId">`, а `WlSelect` кладёт `id` на `div[role=combobox]` — `for` на него не действует, читалка объявляет безымянный список. *Обошли:* `:aria-labelledby="field.labelId"` у каждого такого выбора. *Предлагаем:* `WlField` передаёт в слот готовые атрибуты по типу поля (или `WlSelect` сам берёт `aria-labelledby` из поля через provide).
- **`WlField`: подсказка показывается вместе с ошибкой** («Не короче 8 символов» и та же ошибка — дважды); слота для действия рядом с подписью вне `<label>` нет («Забыли пароль?»). *Обошли:* `check.hint()` в `useFormCheck` — подсказка только без ошибки; кнопка абсолютным позиционированием над полем. *Предлагаем:* прятать подсказку при ошибке (или проп); слот `labelAction`.
- **`WlSelect`:** нет слота `prefix` / значка и вида `ghost`; окно нельзя сделать шире поля (у списка `min-width` инлайном — перебивается только `!important`); поле поиска (`filter`) всегда `sm`; группы — только `{ label, items }`; `update:modelValue` типизирован с `null` и без `clearable`. *Обошли:* значок — в слоте `value`; `overlay: { class: 'min-w-80!' }` в `pt`; группы перекладываем в `{ label, items }`; `null` отсекаем в обработчике. *Предлагаем:* слот `prefix` и `variant="ghost"`; проп `overlayMinWidth` (или `min-width` из токена, а не инлайном); размер поиска от `size`; `option-group-*` для любых полей; `null` в типе — только при `clearable`.
- **`WlPasswordInput`:** значок «показать» жёстко 13 px (проп `size` теряется при слиянии `pt`); без `placeholder` подставляется «Пароль» из локали. *Обошли:* `placeholder=""` в своей обёртке `AuthPassword`; значок оставили. *Предлагаем:* размер значка от размера поля или токеном; без `placeholder` — пусто.
- **`WlTextarea`: жёсткий `min-height: 88px`** — `rows="2"` и `auto-resize` не делают поле ниже. *Предлагаем:* высота от `rows`, `min-height` — токеном.
- **`WlSwitch`: нет `description`** со связкой `aria-describedby`. *Обошли:* пояснение — свой абзац с `id`, у переключателя — `aria-describedby` (`settings/NotificationsCard.vue`). *Предлагаем:* проп и слот `description`.
- **`WlSlider`:** нет события конца перетаскивания (`change` / `commit`); нет токенов цвета ручки и дорожки; `--wl-slider-max-width` по умолчанию 320 px. *Обошли:* `@change` нативного `input type=range` (команда пивоварне уходит, когда ползунок отпустили); цвета ручки в рамках стиля — подменой `--wl-bg` / `--wl-accent` в `style` слайдера (`recipe/StyleRanges.vue`); ширина — `class="max-w-none"`. *Предлагаем:* событие `change` (конец перетаскивания), `--wl-slider-thumb-*` / `--wl-slider-track-*`, без ограничения ширины по умолчанию.
- **`WlNumberInput`: нет пустого значения, по умолчанию `max=99`.** *Мешает:* `null` показывает «null» (или 0), очистить поле нельзя; `120` без `max` молча обрезается до 99. *Обошли:* `AppNumberInput`. *Предлагаем:* `modelValue: number | null` (проп `nullable`), по умолчанию без пределов; `maximumFractionDigits` отдельно от `precision`.

### Показ данных

- **`WlCard`:** текст захардкожен приглушённым (`color: var(--wl-text-2)` в `.wl-card__content`), фон — цвет страницы, токенов нет; нет `min-width: 0` / `overflow` — в сетке длинное содержимое раздвигает колонку; всё в слоте `title` наследует заголовочный шрифт (кнопки и описание под заголовком). *Обошли:* `wl.app`: фон `--wl-bg-raised`, текст `--wl-text`, `min-width: 0`, кнопкам в заголовке — шрифт интерфейса; описанию — `font-sans font-normal`. *Предлагаем:* `--wl-card-bg`, `--wl-card-content-color`; `min-width: 0` по умолчанию; шрифт заголовка — только на элементе заголовка, слоты `subtitle` и `actions`.
- **`WlTag`: шрифт не зависит от `size`** — `sm` и `lg` меняют только отступы. *Обошли:* общий размер токеном (14 px). *Предлагаем:* размер текста от `size`.
- **`WlEmpty`:** пунктирная рамка без способа отключить; размеры текста без своих токенов. *Обошли:* `wl.app` — рамка снята, заголовок 18 px, описание 16 px. *Предлагаем:* `variant="plain"` (без рамки), `--wl-empty-title-size` / `--wl-empty-desc-size`.
- **`WlProgress`: ширина по умолчанию ограничена.** *Обошли:* токен `--wl-progress-max-width: none`. *Предлагаем:* без ограничения по умолчанию.

### Окна

- **`WlDialog` / `WlDrawer` без `description`** (подзаголовка со связкой `aria-describedby`); текст содержимого захардкожен приглушённым. *Обошли:* абзац в начале содержимого; цвет — `wl.app`. *Предлагаем:* проп и слот `description`; `--wl-dialog-content-color`.
- **`WlDrawer`: крестик 14 px** — мелкий для пальца и для 40+. *Предлагаем:* размер кнопки закрытия от токена `--wl-iconbtn-size`.
- **`WlPopover`:** нет `v-model:visible` и привязки к элементу по ref (открыть программно — только через `ref` компонента и `show()`/`hide()`); ширина жёстко 280 px; текст содержимого 13 px приглушённым цветом. Закрытие из кода (`hide()`) не возвращает фокус на кнопку — он падает на `body`. *Обошли:* `ref` + `hide()`, события `open` / `close`, фокус на кнопку — сами после `hide()` (`brew/day/GravityHelper.vue`); ширина — `--wl-popover-width` через `pt`; текст — классами на содержимом. *Предлагаем:* `v-model:visible`, проп `anchor` (элемент или ref); ширина `auto` с `max-width` токеном; цвет и размер текста — токенами.
- **Окно поверх окна рисуется по порядку в DOM, а не по порядку открытия.** *Мешает:* у `.wl-mask` всех окон один `z-index` (`--wl-mask-z`); фокус и клики Legato отдаёт последнему открытому (нижние помечает `inert`), а выше рисуется то, чей телепорт позже в `body`. Панель, смонтированная при старте приложения (вход), открывшись поверх `WlDialog`, оказывается под ним — видно окно, а нажимается панель. *Обошли:* `.wl-mask[inert] { z-index: calc(var(--wl-mask-z) - 1) }` в `wl.app`. *Предлагаем:* стек окон с растущим `z-index` (или перенос маски открываемого окна в конец `body`).
- **Подтверждение: только `message`.** `useWlConfirm().confirm()` копирует известные поля, остальное теряется; значок кнопки не задать. *Обошли:* `AppConfirm` (слоты `default` / `footer`) и `useState` для списка. *Предлагаем:* поля `description`, `acceptIcon`, `data` (передаётся в слоты), `message` — необязательным.
