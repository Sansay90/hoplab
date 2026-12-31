import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createWlTheme, parseWlThemeConfig } from 'legato-ui/theme'

// Тема Legato для Hoplab: палитра — в *.theme.json, CSS собирает `pnpm theme` (legato-theme). Тест держит их
// в синхроне (поправили палитру — перегенерируйте CSS) и проверяет контраст пар, которые считает генератор.
const DIR = new URL('../../app/assets/css/legato/', import.meta.url)
const THEMES = ['hoplab', 'hoplab-dark']

describe('тема Legato', () => {
  for (const name of THEMES) {
    const config = parseWlThemeConfig(JSON.parse(readFileSync(new URL(`${name}.theme.json`, DIR), 'utf8')))
    const result = createWlTheme(config)

    it(`${name}: CSS совпадает с конфигом (pnpm theme)`, () => {
      expect(readFileSync(new URL(`${name}.css`, DIR), 'utf8')).toBe(result.css)
    })

    it(`${name}: контраст текста и кнопок — с запасом`, () => {
      const failed = result.contrast.filter(c => !c.passes).map(c => `${c.name}: ${c.ratio.toFixed(2)}`)
      expect(failed).toEqual([])
    })
  }

  it('светлая и тёмная — один бренд поверх своей базовой темы', () => {
    const light = parseWlThemeConfig(JSON.parse(readFileSync(new URL('hoplab.theme.json', DIR), 'utf8')))
    const dark = parseWlThemeConfig(JSON.parse(readFileSync(new URL('hoplab-dark.theme.json', DIR), 'utf8')))
    expect([light.name, light.baseTheme, light.mode]).toEqual(['hoplab', 'legato', 'delta'])
    expect([dark.name, dark.baseTheme, dark.mode]).toEqual(['hoplab', 'legato-dark', 'delta'])
  })
})
