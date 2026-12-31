import { wlThemeInitScript } from 'legato-ui/composables'
import { COLOR_MODE_KEY, LEGATO_THEMES } from '../../app/utils/legato'

// Тема Legato до первой отрисовки: сервер выбора темы не знает (он в localStorage, как у @nuxtjs/color-mode), поэтому
// в <head> каждой страницы — и отрисованной сервером, и SPA — встаёт скрипт Legato: читает тот же ключ (light / dark /
// system, «system» — по настройке ОС) и ставит data-wl-theme на <html> раньше, чем браузер нарисует страницу.
// Дальше атрибут ведёт plugins/legato.ts.
const script = wlThemeInitScript({ themes: LEGATO_THEMES, storageKey: COLOR_MODE_KEY })

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('render:html', (html) => {
    html.head.push(`<script>${script}</script>`)
  })
})
