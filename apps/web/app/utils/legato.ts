// Темы Legato UI: базовые светлая и тёмная, бренд Hoplab (data-wl-brand) — поверх обеих (assets/css/legato).
// Ими пользуются plugins/legato.ts (атрибут <html> по переключателю темы) и server/plugins/legato-theme.ts.

/** data-wl-theme для светлой и тёмной темы Nuxt (useColorMode). */
export const LEGATO_THEMES = { light: 'legato', dark: 'legato-dark' } as const

/** Ключ, под которым @nuxtjs/color-mode хранит выбор темы (light / dark / system) в localStorage. */
export const COLOR_MODE_KEY = 'nuxt-color-mode'

/** Цвет в духе Nuxt UI (color у UBadge, UButton, UAlert, его же отдают утилиты: batchStatus и т. п.) → tone Legato. */
export const LEGATO_TONES = {
  primary: 'accent',
  secondary: 'neutral',
  neutral: 'neutral',
  info: 'info',
  success: 'success',
  warning: 'warning',
  error: 'danger',
} as const satisfies Record<string, 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'danger'>

export type UiColor = keyof typeof LEGATO_TONES

/** tone Legato по цвету Nuxt UI: toneOf('error') → 'danger'. */
export const toneOf = (color: UiColor) => LEGATO_TONES[color]
