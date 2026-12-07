// Стили BJCP 2021 и их рамки (data/bjcp-2021.json, генерирует scripts/bjcp.py).
import data from '~/data/bjcp-2021.json'
import { SEP } from '@hoplab/core'

type Span = [number, number] | null

export interface BjcpStyle {
  code: string
  name: string
  category: string
  og: Span
  fg: Span
  ibu: Span
  ebc: Span
  abv: Span
}

export const STYLES = data as BjcpStyle[]

/** Ключ стиля в справочнике: под одним кодом бывает несколько стилей — подстили 21B Specialty IPA. */
export function styleKey(style: { code: string; name: string }) {
  return `${style.code}|${style.name}`
}

const BY_KEY = new Map(STYLES.map(s => [styleKey(s), s]))
const BY_CODE = new Map([...STYLES].reverse().map(s => [s.code, s]))   // первый под кодом — сам стиль, без подстиля

export function styleByKey(key: string | null | undefined) {
  return key ? BY_KEY.get(key) ?? null : null
}

/** Стиль рецепта в справочнике: по коду и названию; название не из справочника — по одному коду. */
export function styleOf(style: { code?: string | null; name: string } | null | undefined) {
  if (!style?.code) return null
  return BY_KEY.get(styleKey({ code: style.code, name: style.name })) ?? BY_CODE.get(style.code) ?? null
}

/** Где значение относительно рамок стиля: ниже, в рамках, выше; null — сравнивать не с чем. */
export function rangePosition(value: number | null | undefined, span: Span) {
  if (value == null || !span) return null
  return value < span[0] ? 'low' : value > span[1] ? 'high' : 'in'
}

/** «5B · Kölsch», «Авторский: хмельной лагер», «Авторский рецепт»; стиль не задан — «Стиль не выбран». */
export function styleLabel(style: { code?: string | null; name: string } | null | undefined) {
  if (!style) return 'Стиль не выбран'
  if (style.code) return `${style.code}${SEP}${style.name}`
  return style.name.trim() ? `Авторский: ${style.name.trim()}` : 'Авторский рецепт'
}
