# Переезд интерфейса на Legato UI

Рабочий документ переезда `apps/web` с Nuxt UI 4 на [Legato UI](https://legato-ui.ru/ru/docs/) (пакет `legato-ui`, Vue 3, компоненты `Wl*`, токены `--wl-*`). Этап 1 — основа и две пробные страницы — сделан; остальные страницы переводятся по образцу ниже. Документ правится по ходу: перевели страницу — отметьте в «Страницы», нашли подводный камень — допишите.

Версия на момент этапа 1 — **legato-ui 1.7.0**. Пакету в `node_modules` (типы `dist/*.d.ts`, `dist/manifest.json` — пропсы, слоты и события всех компонентов) верить больше, чем памяти и сайту.

## Коротко: как устроено

| Что | Где | Как |
|---|---|---|
| Подключение | `app/plugins/legato.ts` | `WlConfig` (русская локаль `wlLocaleRu`, ссылки — `NuxtLink`, иконки Lucide), `WlToastService`, `WlConfirmationService`; плагин ставится в каждое приложение Vue — на сервере это своё приложение на запрос |
| Стили | `app/assets/css/main.css` | порядок слоёв `theme, base, wl, components, utilities`; `legato-ui/styles/base.css`, темы `legato` и `legato-dark`, бренд `assets/css/legato/*.css`; размеры для 40+; цвета Nuxt UI привязаны к токенам Legato |
| Тема | `server/plugins/legato-theme.ts`, `plugins/legato.ts` | `<html data-wl-theme="legato|legato-dark" data-wl-brand="hoplab">`; скрипт в `<head>` ставит тему до отрисовки, дальше — по `useColorMode()` |
| Палитра | `assets/css/legato/hoplab*.theme.json` → `pnpm theme` | `createWlTheme` (режим delta) поверх светлой и тёмной Legato; тест `test/unit/theme.test.ts` |
| Каркас | `components/app/Shell.vue`, `AppSidebar.vue`, `components/page/*` | `AppShell` вместо `UDashboardGroup`, `PagePanel` / `PageNavbar` / `PageToolbar` / `PageSidebarToggle` |
| Иконки | `@nuxt/icon` | `<Icon name="i-lucide-…">` в разметке; в пропсах Legato (`icon="i-lucide-…"`) — через `WlConfig.icons` |
| Тосты | `useWlToast()` | `WlToast` в `app.vue`; `useCommand` / `useErrorToast` — уже на нём |
| Подтверждения | `useConfirm()` | тот же вызов `await confirm({ title, … })`, внутри — сервис Legato; окно — `AppConfirm` в `app.vue` |
| Формы | `WlField` + `useFormCheck()` | вместо `UForm` / `UFormField`; образец — `components/equipment/EquipmentModal.vue` |
| Числа | `AppNumberInput` | вместо `UInputNumber`; пустое значение — `null` |

## Сосуществование с Nuxt UI

До конца переезда Nuxt UI установлен, `UApp` остаётся в `app.vue`, непереведённые страницы работают как раньше.

- **Слои CSS.** Первой строкой `main.css` — `@layer theme, base, wl, components, utilities;`. Legato объявляет свои слои `wl.reset, wl.tokens, wl.components` — они встают внутрь `wl`, то есть между preflight Tailwind (`base`) и утилитами. Поэтому preflight (`button { background: transparent }` и т. п.) не перебивает компоненты Legato, а утилиты раскладки на компонентах (`class="w-full"`, `flex-1`, `hidden nav:inline-flex`) — перебивают их собственные правила. Компоненты Nuxt UI — утилиты, Legato их не задевает (у него только классы `.wl-*`).
- **`reset.css` Legato не подключён:** его работу делает preflight, а сам он ставит `body { font-size: 14px }` и поменял бы непереведённые страницы.
- **Поправки к компонентам Legato** — в подслое `@layer wl.app` в `main.css` (после `wl.components`): перебивают Legato, но не утилиты. Без слоя правило перебило бы и `class="…"` на компоненте.
- **Цвета.** `--ui-bg`, `--ui-text*`, `--ui-border*` Nuxt UI указывают на токены Legato (`--wl-bg`, `--wl-text`, `--wl-text-2`, `--wl-border`…). Утилиты `text-muted`, `text-highlighted`, `bg-elevated`, `border-default`, `divide-default` на переведённых страницах дают цвета Legato, а непереведённые страницы — в той же палитре и в той же теме. Акцент Nuxt UI (`primary` — amber из `app.config.ts`) свой: на переведённых страницах акцент — `variant="primary"` / `tone="accent"` компонентов Legato; утилиты `text-primary`, `bg-primary/15` для значков и подложек можно оставлять.
- **Каркас.** `AppShell` отдаёт непереведённым страницам контекст `UDashboardGroup` (`provideDashboardContext`): их `UDashboardNavbar` (кнопка меню на телефоне) и `UDashboardSidebarCollapse` управляют новым меню. Ширина «телефона» у всех одна — 900 px, как у `WlSidebar` (вариант Tailwind `nav:` / `max-nav:`; кнопки Nuxt UI подогнаны в `app.config.ts`).
- **Окна разных библиотек не вкладывать друг в друга.** Окно Nuxt UI (reka-ui: `UModal`, `USlideover`) ловит фокус и выключает клики вне себя (`pointer-events: none` на `body`), а окна Legato телепортируются в `body` — внутри открытого `UModal` окно Legato некликабельно. Поэтому `BrewStartModal` (открывает `EquipmentModal`) переведён вместе с ним. Подтверждения (`useConfirm`) и тосты теперь Legato: из открытого окна Nuxt UI (`ManualSlideover`, `DumpModal`, `AuthDrawer`) подтверждение не звать; тост там виден, но его кнопки не нажимаются, пока окно открыто.
- **Тосты двух видов.** `useCommand` / `useErrorToast` — уже Legato (вверху справа, под шапкой). Прямые `useToast()` Nuxt UI остались в `reset.vue`, `verify.vue`, `auth/Drawer.vue`, `settings/AccountCard.vue`, `settings/ProfileCard.vue`, `recipe/RecipeEditor.vue` — переводятся вместе со своими страницами.

## Компонент Nuxt UI → что вместо него

Все 37 компонентов Nuxt UI, которые были в `apps/web/app` (`grep -rhoE '<U[A-Z][A-Za-z]+' apps/web/app | sort | uniq -c`). Импорт Legato — явный: `import { WlButton } from 'legato-ui'` (модуля Nuxt и автоимпорта у Legato нет; так и лучше для дерева зависимостей). Цвет Nuxt UI → tone Legato: `toneOf(color)` из `utils/legato.ts` (`primary` → `accent`, `error` → `danger`, `neutral`, `info`, `success`, `warning` — как есть).

| Nuxt UI | Вместо | Отличия и как переводить |
|---|---|---|
| `UApp` | `WlConfig` в `plugins/legato.ts`, `WlToast` + `AppConfirm` в `app.vue` | `UApp` уходит последним, когда не останется ни одного `U*` (вместе с ним — `@nuxt/ui`, `@import "@nuxt/ui"` и `app.config.ts`). |
| `UDashboardGroup` | `AppShell` | Уже в `layouts/default.vue`. Ширина меню не меняется мышью (`resizable` нет): 256 px / 72 px свёрнутое. |
| `UDashboardSidebar` | `AppSidebar` (на `WlSidebar`) | Одно на приложение, уже готово. |
| `UDashboardPanel` | `PagePanel` | Те же слоты `header` / `body` / `footer` / default. Тело прокручивается само, с отступами `p-4 sm:p-6` и `gap-4 sm:gap-6`. Пропсы ширины/ресайза не нужны, `id` — можно оставить. |
| `UDashboardNavbar` | `PageNavbar` | Те же слоты `leading`, `title`, `trailing`, `left`, `right`, default (центр, только ≥ lg), `toggle`; проп `title`, `:toggle="false"` — без кнопки меню. Кнопка меню на телефоне — сама. |
| `UDashboardToolbar` | `PageToolbar` | Слоты `left`, `right`, default. |
| `UDashboardSidebarCollapse` | `PageSidebarToggle` | В `#leading` шапки, как было. Только на ширине ≥ 900 px. |
| `UNavigationMenu` | `AppSidebar` / `WlNavigationMenu` / `WlNavItem` | Вертикальное меню разделов уже в `AppSidebar` (подпункты — в слоте `item` у `WlSidebar`). Горизонтальное — `WlNavigationMenu` (`items` с `label`, `to`/`href`; один уровень вложенности). |
| `UButton` | `WlButton`; только значок — `WlIconButton` | `label` → текст в слоте; `icon` → `<template #icon><Icon name="…" class="size-5" /></template>`; `trailing-icon` → то же + `icon-position="end"` (значок один). `color` + `variant` → `variant` (`primary` · `secondary` (обводка) · `ghost` · `soft` · `link`) + `tone` (`accent` · `success` · `danger` · …): `color="primary"` (solid) → `variant="primary"`; `color="neutral" variant="outline"` → `variant="secondary"` (по умолчанию); `color="neutral" variant="ghost"` → `variant="ghost"`; `variant="soft"` → `variant="soft"`; `color="error"` → `tone="danger"`. `size`: `xs` `sm` `md` `lg` (44 / 52 px у нас). `block`, `loading`, `disabled`, `type`, `to`, `href` — как было. `square` — `WlIconButton` (`icon="i-lucide-…"` — через реестр иконок, `aria-label` обязателен; `variant`: `ghost` (по умолчанию) · `secondary` · `soft`; `size`: `md` · `sm`). Подпись только на широком экране (`:ui="{ label: 'hidden sm:inline' }"`) → `<span class="hidden sm:inline">` + `aria-label`. |
| `UIcon` | `<Icon>` из `@nuxt/icon` | `<Icon name="i-lucide-hop" class="size-5" />` — тот же компонент, что был внутри `UIcon`. |
| `UCard` | `WlCard` | Слот `header` Nuxt UI → слот `title` (`header` у Legato — картинка во всю ширину без отступов); `footer` — так же. Отступы — токенами (у нас 20 px), `:ui="{ body: 'p-0' }"` → `:pt="{ content: { class: 'p-0' } }"`. Фон — «приподнятая» поверхность темы, текст — основной цвет (`@layer wl.app`). |
| `UBadge` | `WlTag` (метка), `WlBadge` (счётчик, точка), `WlPill` (статус с точкой) | `label` → слот; `color` → `tone`; `variant="subtle"` — вид `WlTag` по умолчанию; `size="sm"` есть. |
| `UAlert` | `WlAlert` | `color` → `tone` (`info` по умолчанию), `title` — проп, `description` → слот default, `actions` → слот `action`, `close` → `closable` + событие `close`. Значок ставит сам по `tone` (`icon` не нужен). |
| `UEmpty` | `WlEmpty` | `icon` (через реестр), `title`, `description`; `actions` → слот `action` с `WlButton`. `variant="naked"` не нужен (у `WlEmpty` нет рамки). |
| `USkeleton` | `WlSkeleton` | Размер — пропсами `width` / `height` (`height="12rem"`), не классами; `preset="text"` + `lines`. |
| `UProgress` | `WlProgress` | `value` 0…100 (или `max`), `tone`, `indeterminate`, `thin`, `show-value`; подпись — `aria-label`. |
| `USeparator` | `WlDivider` | С текстом — слот default; `orientation`. |
| `ULink` | `NuxtLink` или `WlLink` | `WlLink` — с `tone` и состоянием `active`; ссылки идут через `NuxtLink` (`WlConfig.linkComponent`). |
| `UTooltip` | `WlTooltip` или директива `WlTooltipDirective` | `text` → `content`; оборачивает элемент слотом default. |
| `UPopover` | `WlPopover` | Кнопка — слот `trigger` (`{ toggle, attrs }` — `v-bind="attrs"` на кнопку), `trigger="click"`, `placement` / `align`; содержимое — default. |
| `UDropdownMenu` | `WlMenu popup` | Слот `trigger` (`{ toggle, attrs }`), `items` — плоский список: группы `[[…], […]]` → `{ separator: true }` между ними, `{ type: 'label' }` → `{ header: '…' }`, `onSelect` → `command`, `color: 'error'` → `danger: true`, `children` → `items`, `type: 'checkbox'` + `checked` + `onUpdateChecked` → `type: 'checkbox'`/`'radio'` + `checked` + `onCheckedChange`/`command`; `to` — как было. `:content="{ align: 'end', side: 'top' }"` → `placement="top" align="end"`. Образцы — `AppSidebar.vue`, `recipe/view/Actions.vue`. |
| `UModal` | `WlDialog` | `v-model:open` → `v-model:visible`; `title` → `header`; `description` → первый абзац в содержимом (своего поля нет); слоты `body` → default, `footer` → `footer` (кнопки справа, своих обёрток не нужно); `content` (своя разметка целиком) → default + `:closable="false"`. Ширина — `width="40rem"` (по умолчанию 420 px), на телефоне во весь экран — `fullscreen="mobile"`. Закрытие кликом по фону — `dismissible`. Образцы — `brew/StartModal.vue`, `equipment/EquipmentModal.vue`, `recipe/PhotoViewer.vue`. |
| `USlideover` | `WlDrawer` | `v-model:visible`, `header`, `position` (`right` по умолчанию, `left`, `bottom`…), `size` / `width`, слоты default / `footer`. |
| `UTabs` | `WlTabs` или `WlSegmented` | `WlTabs`: `items` с `key` и `label`, содержимое — слот `panel` (`{ item }`), `v-model` — `key`. Переключатель без панелей — `WlSegmented` (`options` `{ label, value }`, `value` — строка). |
| `UCollapsible` | `WlAccordion` или `<details>` | Один раскрывающийся блок проще сделать `<details>`/`<summary>` с классами Tailwind; несколько — `WlAccordion` (`items` с `key`, `title`; слот `item`). |
| `UForm` | `<form>` + `useFormCheck()` | См. «Формы». |
| `UFormField` | `WlField` | `label`, `required`; `help` и `description` → `hint`; `error` → `error`; `hint` Nuxt UI (единица справа от подписи) → `unit` у `AppNumberInput` или текст в подписи. Связь с полем — слот: `<WlField v-slot="field">` → у поля `:id="field.inputId" :aria-describedby="field.ariaDescribedby" :invalid="field.invalid"`. |
| `UFieldGroup` | `WlFieldGroup` | Кнопки и поля — прямо в default (рамки склеиваются); `prefix` / `suffix` — подписи-«приставки» с рамкой. |
| `UInput` | `WlInput` | `icon` / `leading-icon` → слот `prefix` с `<Icon>`; `trailing` → `suffix`; `size`: `sm` `md` `lg`; `clearable`, `loading`, `show-count`. Атрибуты (`maxlength`, `max`, `autofocus`, `id`, `aria-*`, `@blur`) уходят на сам `<input>`, `class` — на обёртку. Модель — всегда строка. |
| `UInputNumber` | `AppNumberInput` | `v-model` — `number | null` (пусто — `null`), `min`, `max`, `step`, `digits` (вместо `format-options.maximumFractionDigits`), `unit` (единица внутри поля), `placeholder`, `size`; `:controls="false"` — без кнопок «−»/«+» (`:increment="false" :decrement="false"`, строки таблиц, замеры), `fixed` — знаков после запятой не меньше (`format-options.minimumFractionDigits`: «1,050», «0,0»), `required` — пустым не бывает (стёрли — прежнее число), событие `commit` — ввод закончен (ушли из поля или Enter, значение уже в пределах). `step-snapping` не нужен: шаг не прилипает к сетке. `WlNumberInput` не брать — см. «Чего нет в Legato». |
| `UTextarea` | `WlTextarea` | `autoresize` → `auto-resize`, `maxrows` → `max-rows`, `rows`; `size`: `sm` · `md`. |
| `USelect` | `WlSelect` | `items` → `options` + `option-label="label" option-value="value"` (без них моделью станет весь объект); пустое значение — `null`, а не `undefined`; `placeholder`, `size`, `clearable`; свой вид пункта — слот `option`, выбранного — `value`. |
| `USelectMenu` | `WlSelect filter` (поиск по списку) или `WlAutocomplete` | Описание под пунктом — слот `option`. |
| `URadioGroup` | `WlRadioGroup` | `items` → `options` + `option-label` / `option-value`; `variant="card"` → своя разметка в слоте `option` (`{ option, checked }`); `legend` или `aria-label`. |
| `USwitch` | `WlSwitch` | `label` → текст в слоте default; `size`: `sm` · `md`. |
| `USlider` | `WlSlider` | `min`, `max`, `step`, `range`, `marks`, `zones` (цветные интервалы — то, что `StyleRanges` рисует руками); `@change` — `@update:modelValue`. Тонкой подгонки вида (`ui.track`, `ui.thumb`) нет — токены `--wl-slider-*` или `pt`. |
| `UError` | своя разметка в `error.vue` | `WlEmpty` + `WlButton` (в `error.vue` `UApp` пока нужен). |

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

Перевод страницы почти механический: `UDashboardPanel` → `PagePanel`, `UDashboardNavbar` → `PageNavbar`, `UDashboardSidebarCollapse` → `PageSidebarToggle`. Кнопка «назад» — `<WlIconButton icon="i-lucide-arrow-left" to="/recipes" aria-label="…" />`. Тело прокручивается внутри панели (каркас во всю высоту окна) — `sticky top-0` в теле и якоря `#comments` работают относительно него. Свёрнутость меню — `useAppShell()` (`collapsed`, `setCollapsed`, `mobileOpen`, `closeMobile`); cookie `hoplab-sidebar` пишется только вошедшему.

## Иконки

Иконки остаются Lucide через `@nuxt/icon` (`<Icon>`), модуль теперь подключён явно. Почему не `WlIcon` со своими SVG: в наборе Legato ~140 общих значков — нет хмеля, бокала, колоса, котла, термометров и половины того, что нужно пивовару; перерисовывать их — работа и риск разнобоя. `@nuxt/icon` уже работает при SSR и собирает в клиентский бандл только используемые иконки (`icon.clientBundle` в `nuxt.config.ts`: сканер + список `ICONS` для имён, собранных динамически), без запросов в сеть.

Компонентам Legato, которые принимают иконку пропсом (`WlIconButton`, `WlEmpty`, `WlNavItem`, `WlTag`, пункты `WlMenu`), имя `i-lucide-…` передаётся как есть: `WlConfig.icons` в `plugins/legato.ts` отдаёт на любое такое имя компонент-переходник к `<Icon>`. Имя, собранное в коде (`equipmentIcon(kind)`, `additionView(m).icon`), должно быть в `ICONS` — как и раньше. У `WlButton` пропа иконки нет — только слот `#icon`.

## Формы

`UForm` с `:validate` заменяет `useFormCheck(state, validate)` (`composables/useFormCheck.ts`, тест `test/unit/formCheck.test.ts`): проверки проекта (`checkEmail`, `checkNick`, `checkNewPassword` → `{ name, message }[]`) подходят без изменений.

```vue
<script setup lang="ts">
const check = useFormCheck(() => ({ name: name.value }), s => (s.name.trim() ? [] : [{ name: 'name', message: 'Введите название' }]))
watch(open, on => on && check.reset())          // окно открыли заново — ошибки спрятаны до касания
</script>

<template>
  <form novalidate @submit.prevent="check.submit(save)">
    <WlField v-slot="field" label="Название" required :error="check.error('name')">
      <WlInput :id="field.inputId" v-model="name" :invalid="field.invalid" :aria-describedby="field.ariaDescribedby" @blur="check.touch('name')" />
    </WlField>
  </form>
</template>
```

Ошибка поля видна после того, как из него ушли (`touch`), или после попытки отправить (`submit` — показывает все и не зовёт действие, пока есть ошибки), — как `validate-on="change"` у `UForm`. Кнопка «Сохранить» снаружи формы — `type="submit" form="id-формы"`. Образец — `components/equipment/EquipmentModal.vue`.

## Тосты и подтверждения

- `useToast().add({ title, description, color, icon, actions })` → `useWlToast()`: `toast.success(title, { detail })`, `.error`, `.warning`, `.info`; кнопка — `{ action: { label, onClick } }` (одна); значок Legato ставит по тону. Звать в `setup`. Обычно хватает `useCommand().exec(action, 'Сохранено')` и `useErrorToast()`.
- `useConfirm()` — прежний вызов: `if (await confirm({ title, description, items, confirmLabel, confirmIcon, color }))`. Внутри — `useWlConfirm()`; то, чего в Legato нет (список `items` и значок кнопки), рисует `AppConfirm`. Звать в `setup` компонента (не в обработчике): сервис отменяет вопрос, когда компонент уходит.

## Окна и SSR

- Окна Legato (`WlDialog`, `WlDrawer`, `WlMenu popup`, `WlPopover`, `WlConfirmDialog`) телепортируются в `body` только после монтирования: при SSR телепорт выключен и закрытое окно — пустые комментарии на месте. Расхождений гидратации это не даёт, `ClientOnly` не нужен; проверено и с окном, открытым уже при отрисовке на сервере.
- **`WlToast` и `AppConfirm` стоят в `app.vue` до `NuxtLayout`** — не переставлять. `WlToast` телепортируется в `body` и при SSR; телепорты в `body` при оживлении разбираются по порядку компонентов, а на сервере страница (асинхронный компонент) дописывает свои метки телепортов позже общих окон. Если общие окна стоят после страницы, страница без `await` в `setup` забирает чужие метки — «Hydration node mismatch … at `<WlToast>`». Окна, общие на приложение, — только туда же, до страницы.
- Обычные правила SSR проекта остаются: страницы, которые рендерит сервер (каталог, рецепт), не трогают `window` / `localStorage` при создании. Медиазапросы `WlSidebar` срабатывают в браузере — на сервере меню рисуется «как на компьютере», на телефоне его прячет CSS до оживления.
- Тема: сервер не знает выбора и отдаёт `data-wl-theme="legato"`, скрипт в `<head>` (`wlThemeInitScript` Legato с ключом `nuxt-color-mode`) до первой отрисовки ставит тёмную, если её выбрали. Пока страница оживает (`colorMode.unknown`), плагин не трогает атрибут — тёмная тема не мигает светлой.

## Темы и токены

- Палитра — `assets/css/legato/hoplab.theme.json` (светлая, база `legato`) и `hoplab-dark.theme.json` (тёмная, база `legato-dark`): фон и поверхности — «солод» (как прежняя шкала `malt`), основное действие — янтарь (`#f0a10a` / `#fbbf24`) с тёмным текстом, ссылки и выделение — тёмный янтарь. После правки — `pnpm --filter @hoplab/web theme`; тест сверяет CSS с конфигом и проверяет контраст пар генератора (все ≥ 4,5:1 для текста).
- Размеры для 40+ (текст 16 px, кнопки и поля 44 / 52 px, свитчи и метки крупнее, поля во всю ширину колонки) и шрифты (Fira Sans, заголовки — Fira Sans Extra Condensed) — в `main.css`, `@layer wl.tokens`, общие для обеих тем. Шрифт Legato Sans не подключён: интерфейс остаётся в своей гарнитуре, пока половина страниц на Nuxt UI — иначе разнобой.
- В своей вёрстке на переведённых страницах цвета — утилитами (`text-muted`, `bg-elevated`, `border-default` — это токены Legato) или прямо `var(--wl-…)`. Свои цвета вида `text-neutral-500` не писать.

## Страницы

| Страница | Состояние | Что внутри (переводить вместе) |
|---|---|---|
| `layouts/default.vue`, `components/app/AppSidebar.vue`, `AuthGate.vue` | **переведено** | каркас, меню, аккаунт, колокольчик (число непрочитанных), витрина закрытого раздела |
| `pages/recipes/[id]/index.vue` (рецепт, SSR) | **переведено** | `components/recipe/view/*`, `Section.vue`, `Photos.vue`, `PhotoViewer.vue`, `Description.vue`, `WaterSummary.vue`, `RecipeProfile.vue`, `FermentProfile.vue`, `brew/StartModal.vue` |
| `pages/equipment/index.vue` | **переведено** | `equipment/EquipmentModal.vue`, `equipment/Fields.vue` (общий с `[id].vue`) |
| `pages/equipment/[id].vue` | осталось | `equipment/CalibrationCard.vue`, `ConnectionCard.vue` |
| `pages/recipes/index.vue` (каталог, SSR) | осталось | `recipe/RecipeCard.vue` |
| `pages/recipes/new.vue`, `[id]/edit.vue` | осталось | `recipe/RecipeEditor.vue`, `StylePicker.vue`, `StyleRanges.vue` (`USlider` — только в редакторе), `recipe/editor/*` |
| `pages/index.vue`, `pages/brews/index.vue` | осталось | `brew/*.vue` (кроме `StartModal.vue`) |
| `pages/brews/[id].vue` | осталось | `brew/day/*`, `brew/log/*` |
| `pages/settings.vue`, `settings/index.vue`, `settings/notifications.vue` | осталось | `components/settings/*` |
| `pages/notifications.vue`, `pages/brewers/[nick].vue`, `pages/admin/users.vue` | осталось | — |
| `pages/reset.vue`, `pages/verify.vue`, `components/auth/*` | осталось | `UForm` ×2, `AuthDrawer` (`USlideover`) |
| `error.vue`, `app.vue` | в конце | `UError`, `UApp` |

**Как делить между исполнителями** (у каждого свои папки, общих файлов никто не трогает):

1. Каталог и автор: `pages/recipes/index.vue`, `pages/brewers/[nick].vue`, `components/recipe/RecipeCard.vue`.
2. Редактор рецепта: `pages/recipes/new.vue`, `[id]/edit.vue`, `components/recipe/RecipeEditor.vue`, `StylePicker.vue`, `StyleRanges.vue`, `components/recipe/editor/**`.
3. Варочный день и журнал: `pages/brews/[id].vue`, `components/brew/day/**`, `components/brew/log/**`.
4. Главная и список варок: `pages/index.vue`, `pages/brews/index.vue`, `components/brew/*.vue` (кроме `StartModal.vue`).
5. Оборудование и настройки: `pages/equipment/[id].vue`, `components/equipment/CalibrationCard.vue`, `ConnectionCard.vue`, `pages/settings*.vue`, `pages/settings/**`, `components/settings/**`.
6. Вход и служебное: `components/auth/**`, `pages/reset.vue`, `verify.vue`, `notifications.vue`, `admin/users.vue`.

Общее — только владелец основы, по запросу: `assets/css/**`, `plugins/legato.ts`, `server/plugins/legato-theme.ts`, `components/app/**`, `components/page/**`, `composables/useConfirm.ts`, `useCommand.ts`, `useFormCheck.ts`, `useAppShell.ts`, `utils/legato.ts`, `utils/numberInput.ts`, `app.vue`, `app.config.ts`, `nuxt.config.ts`, этот документ (отметки в таблице — каждый свою строку). Последним шагом, когда `grep -rn '<U[A-Z]' apps/web/app` пуст: `error.vue`, убрать `UApp`, `@nuxt/ui`, мост `provideDashboardContext` в `AppShell`, `app.config.ts`; утилиты цветов (`text-muted` и др.) — в `@theme` `main.css` на `--wl-*`; выборочные стили Legato вместо `base.css`.

Перевели — проверка: `grep -n '<U[A-Z]' <файлы>` пусто; `pnpm lint && pnpm typecheck`; для SSR-страниц — сборка и браузер без ошибок гидратации (как в этапе 1, см. ниже).

## Подводные камни

- **`WlSelect` без `option-value` отдаёт объект целиком**, а `null` у него — «ничего не выбрано» (у `USelect` было `undefined`).
- **`WlNumberInput` по умолчанию `min=0`, `max=99`** и не умеет пустое значение — не использовать, есть `AppNumberInput`.
- **Атрибуты у полей Legato делятся:** `class`/`style` — на обёртку, остальное (`id`, `maxlength`, `aria-*`, `@blur`) — на `<input>`. Поэтому `class="w-full"` ставит ширину обёртки, а `:id="field.inputId"` связывает подпись с самим полем.
- **Шрифт в компонентах наследуется** (`--wl-component-*-font-size: inherit`): размер текста в кнопках и пунктах задаёт окружение и токены, а не `size`.
- **У `WlCard` и `WlDialog` текст содержимого по умолчанию приглушённый** (`--wl-text-2`) — у нас перебит в `@layer wl.app` на основной.
- **Меню и окна закрываются по Escape и клику вне** — свой `onKeyStroke('Escape')` не нужен; стрелки для листания в `PhotoViewer` — свои.
- **Вложенные окна** — только Legato в Legato (`StartModal` → `EquipmentModal`); Legato внутри открытого окна Nuxt UI не работает (см. «Сосуществование»).
- **Пункт меню со ссылкой** закрывает меню сам; на телефоне выезжающее меню закрывает `closeMobile()` в `@click` пункта.
- **Тексты `text-xs` (12 px) на переведённых страницах подняты до `text-sm`** — аудитория 40+; мельче 14 px — только подписи осей графиков.
- **Размер бандла.** `legato-ui/styles/base.css` — все компоненты (~225 КБ CSS, ~30 КБ gzip). Пока идёт переезд, так надёжнее (новый компонент не останется без стилей). Когда уйдёт Nuxt UI — перейти на выборочные стили (`legato-ui/styles/tokens.css` + `styles/components/<имя>.css`).

## Проверка SSR и гидратации (как в этапе 1)

```sh
pnpm --filter @hoplab/web build
cd apps/web && PORT=3100 NUXT_API_SERVER=http://127.0.0.1:8000 node .output/server/index.mjs
curl -s http://127.0.0.1:3100/recipes | grep -o '<html[^>]*>'      # data-wl-theme и data-wl-brand — в HTML с сервера
```

Затем Playwright гостем: каталог и рецепт в светлой и тёмной теме (`localStorage['nuxt-color-mode']`), ширина 1280 и 390, в консоли не должно быть `Hydration completed but contains mismatches` и других ошибок; подробности расхождения — только в dev-сборке (`nuxt dev`: «Hydration node mismatch» с цепочкой компонентов). Атрибут `data-wl-theme` до оживления (`domcontentloaded`) и после должен совпадать. Страницы за входом в браузере не открывать.

Этап 1: каталог и рецепт — без ошибок и предупреждений в консоли во всех восьми сочетаниях, тема ставится до отрисовки (`legato-dark` уже на `domcontentloaded`); меню на телефоне, меню темы, просмотр фото (`WlDialog`, закрытие по Escape), сворачивание меню — работают. Окно «Добавить оборудование» и `AppNumberInput` проверены на временной странице без входа (не в репозитории). Бандл: JS 1,42 → 1,51 МБ (432 → 461 КБ gzip), CSS 260 → 487 КБ (40 → 70 КБ gzip; почти всё — `base.css` Legato со всеми компонентами).

## Чего нет в Legato и чем закрыто

| Нет | Закрыто |
|---|---|
| Модуля и инструкции для Nuxt (SSR, порядок слоёв с Tailwind, тема на сервере) | `plugins/legato.ts`, `server/plugins/legato-theme.ts`, порядок слоёв в `main.css` |
| Каркаса приложения (группа «меню + страницы», шапка страницы со слотами) | `AppShell`, `PagePanel`, `PageNavbar`, `PageToolbar`, `PageSidebarToggle` поверх `WlSidebar` |
| Формы с проверкой | `useFormCheck` + `WlField` |
| Числового поля с пустым значением | `AppNumberInput` (`WlFieldGroup` + `WlInput` + `WlButton`; `controls=false` — одно `WlInput`) |
| Описания и своего содержимого в подтверждении | `AppConfirm` (слоты `WlConfirmDialog`) + `useConfirm` |
| Описания (`description`) у `WlDialog` | абзац в начале содержимого |
| Иконок предметной области | `@nuxt/icon` + `WlConfig.icons` |

## Что предложить в Legato UI

Автор Legato UI готов принимать правки. Ниже — находки этапа 1: что не так, как воспроизвести, как обошли у нас, что сняло бы обход. Наружу (issue, PR) пока ничего не отправлено.

1. **Нет инструкции (или модуля) для Nuxt.** Воспроизвести: Nuxt 4 + Tailwind 4, подключить `base.css` как в README — preflight Tailwind (`button { background-color: transparent }`) перебивает `.wl-btn`, если стили Legato попали в сборку раньше Tailwind: слои `wl.*` объявлены первыми и оказываются ниже `base`. Обошли: `@layer theme, base, wl, components, utilities;` первой строкой. Предложение: раздел «Nuxt / Tailwind» в документации с этим порядком слоёв; лучше — модуль `legato-ui/nuxt`: CSS, `WlConfig` с `linkComponent: NuxtLink`, сервисы, скрипт темы в `<head>` и `htmlAttrs`.
2. **`reset.css` задаёт `body { font-size: 14px }`** и `:focus { outline: none }` для всего документа. В смешанном приложении это меняет чужие страницы. Предложение: размер шрифта — токеном (`--wl-font-body-size`) и только для `[data-wl-theme]`-области, сброс — в слое, который можно не подключать без потерь (сейчас так и есть, но стоит прямо написать, что с Tailwind он не нужен).
3. **Скрипт темы (`wlThemeInitScript`) есть только в `legato-ui/composables`**, в документации по SSR — одна фраза «рендерите атрибут на сервере». Предложение: рецепт SSR для Nuxt (nitro-плагин `render:html` с `wlThemeInitScript`, `useHead({ htmlAttrs })` и «не трогать атрибут до оживления»); экспорт `wlThemeInitScript` и `resolveWlTheme` из корня пакета.
4. **Тема не дружит с чужим переключателем «светлая / тёмная».** `useWlTheme` хранит выбор сам; у нас выбор уже ведёт `@nuxtjs/color-mode`. Обошли: тот же ключ `localStorage` (`nuxt-color-mode`) для `wlThemeInitScript` и `computed` от `useColorMode()`. Предложение: в `useWlTheme` — опция «внешняя модель» (`preference: Ref<'light'|'dark'|'system'>`), без своего хранения.
5. **`WlSidebar`: граница «телефона» — жёсткие 900 px в CSS.** Ни токена, ни пропа; совпасть с брейкпоинтами приложения (Tailwind `lg` = 1024) нельзя. Обошли: свой вариант Tailwind `nav:` = 901 px и подгонка кнопок Nuxt UI. Предложение: проп `mobileBreakpoint` или контейнерный запрос с токеном `--wl-sidebar-mobile-breakpoint` (медиазапрос с `var()` не работает — нужен проп с `useWlMediaQuery` и классом `is-mobile`).
6. **`WlSidebar` не знает вложенных пунктов** (раздел → подразделы). Обошли: слот `item` со своим списком `WlNavItem`. Предложение: `WlSidebarItem.children` (раскрытие, активный родитель, в свёрнутом виде — всплывающий список).
7. **Нет каркаса приложения** — аналога `UDashboardGroup` / `Panel` / `Navbar`: шапка страницы со слотами слева/справа, кнопка меню на телефоне, прокручиваемое тело. `WlPageHeader` — заголовок в потоке страницы, не шапка панели. Обошли: `AppShell`, `PagePanel`, `PageNavbar`. Предложение: `WlAppShell` (+ `WlAppHeader`) с теми же слотами и связью с `WlSidebar` (`openMobile`, `togglePinned`) через provide.
8. **`WlNumberInput`: нет пустого значения, по умолчанию `max=99`.** Воспроизвести: `<WlNumberInput v-model="v" />` с `v = null` показывает «null» (или 0 с `format`), очистить поле нельзя — возвращается прежнее число; `v = 120` без `max` обрезается до 99 молча. Обошли: `AppNumberInput`. Предложение: `modelValue: number | null` (пусто — `null`, проп `nullable`), по умолчанию `min=-Infinity`, `max=Infinity`; `maximumFractionDigits` отдельно от `precision` (сейчас `precision` задаёт и минимум знаков).
9. **У `WlButton` нет пропа `icon`**, хотя `WlIconButton`, `WlNavItem`, `WlEmpty`, `WlTag`, пункты меню принимают имя иконки. Каждая кнопка со значком — три строки со слотом. Предложение: `icon` и `iconEnd` (имя или компонент), слот — для особых случаев.
10. **`WlConfig.icons` — только готовый словарь.** Чтобы отдать целый набор (Lucide через `@nuxt/icon`, Iconify), пришлось подсунуть `Proxy` под `markRaw`. Предложение: `iconResolver: (name) => Component | undefined` рядом с `icons`.
11. **Подтверждение: только `message`, без описания и своего содержимого из вызова.** `useWlConfirm().confirm()` копирует известные поля, остальное теряется; значок кнопки не задать. Обошли: `AppConfirm` (слоты `default`/`footer`) и `useState` для списка. Предложение: поля `description`, `acceptIcon`, `data` (любое, передаётся в слоты), и `message` необязательным.
12. **`WlDialog` / `WlDrawer` без `description`** (подзаголовка под заголовком, связанного `aria-describedby`). Обошли: абзац в начале содержимого. Предложение: проп `description` и слот.
13. **Текст в `WlCard` и `WlDialog` захардкожен приглушённым** (`color: var(--wl-text-2)` в `.wl-card__content`, `.wl-dialog__content`), фон карточки — цвет страницы. Токена нет — переопределили классом в своём слое. Предложение: `--wl-card-content-color`, `--wl-card-bg`, `--wl-dialog-content-color`.
14. **Поля ограничены 340 px** (`--wl-dimension-control-max-width`) — в колонке формы поле не тянется во всю ширину даже с `width: 100%`. Обошли токеном `none`. Предложение: по умолчанию без ограничения (ширину задаёт раскладка), ограничение — опцией.
15. **Таблица `pt` по умолчанию для всех компонентов попадает в бандл** с `WlConfig` (`createWlPt` — классы даже для `WlDatePicker`, которого нет в приложении): вход вырос на ~125 КБ (несжатого) при восьми компонентах в каркасе. Предложение: значения `pt` по умолчанию — внутри компонентов (дерево зависимостей выбросит лишнее), `WlConfig` — только переопределения.
16. **Размеры для крупного интерфейса** собираются из десятка токенов (`--wl-dimension-btn-*`, `--wl-font-*-size`, `--wl-dimension-switch-*`…). Предложение: «плотность» темы (`density: comfortable | large`) в `createWlTheme` или готовый файл `scale-large.css`.
17. **`WlNavItem.badge` — 11 px** (`.wl-nav-item__badge`), текст в бейдже не читается при крупном интерфейсе; размер не токен. Предложение: токены `--wl-nav-badge-*`.
18. **Порядок телепортов при SSR.** `WlToast` телепортируется в `body` и на сервере (остальные окна — только после монтирования). Воспроизвести: Nuxt, `<WlToast />` в `app.vue` после `<NuxtLayout>`, страница без `await` с `WlDialog` — в браузере «Hydration node mismatch … at `<WlToast>`» (на сервере метки телепорта страницы попадают в `body` позже, при оживлении — раньше). Обошли: `WlToast` до страницы. Предложение: `WlToast` тоже телепортировать только после монтирования (как `WlDialog`) — очередь тостов при SSR всё равно пуста; и строчка об этом в разделе SSR.
19. **`WlSidebar`: кнопка «закрепить» видна и в выезжающем меню на телефоне**, где она ничего не делает. Обошли: `:pt="{ pinButton: { class: 'max-nav:hidden' } }"`. Предложение: прятать её в мобильном режиме самой.
20. **`WlSidebar`: содержимое шириной развёрнутого меню и в свёрнутом** (`.wl-sidebar__inner` — всегда `--wl-sidebar-expanded-width`): свой подвал с `width: 100%` и выравниванием по центру уезжает за край свёрнутого меню. Обошли: в свёрнутом виде — колонка шириной 48 px слева. Предложение: в слоте `footer` отдавать ширину или класс для свёрнутого вида, а в документации — пример подвала (аккаунт, кнопки).
21. **Мелочи локали и доступности.** `WlNumberInput` без `locale` форматирует как `en` (`localeCode` из `wlLocaleRu` стоит проверить — у нас поле своё); подписи кнопок «−»/«+» в `WlNumberInput` — из локали, а у нашего поля — свои («Меньше»/«Больше»): стоит добавить их в `wlLocaleRu`, если их там нет.
