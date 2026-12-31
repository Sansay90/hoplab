// Числовое поле (AppNumberInput): разбор того, что ввёл человек, вид числа и шаг кнопками «−» / «+».
// Пустое поле — null («не задано»): у WlNumberInput из Legato пустого значения нет, поэтому поле своё
// (docs/design/legato-migration.md, «Что предложить в Legato UI»).

export interface NumberBounds {
  min?: number | null
  max?: number | null
  step?: number | null
  digits?: number | null        // знаков после запятой, не больше
}

/** Текст поля → число: «5,25» и «5.25» — 5.25, пробелы не мешают; пусто — null; не число — undefined. */
export function parseNumberInput(text: string): number | null | undefined {
  const t = text.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')
  if (!t) return null
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return undefined
  return Number(t)
}

/** Число → текст поля по-русски, без разрядных пробелов: 5.25 → «5,25»; null — пусто. fixed — знаков после
 *  запятой не меньше: плотность 1.05 → «1,050» (digits 3, fixed 3), калибровка 0 → «0,0» (fixed 1). */
export function formatNumberInput(v: number | null | undefined, digits = 0, fixed = 0) {
  if (v == null || !Number.isFinite(v)) return ''
  const min = Math.max(0, fixed)
  return v.toLocaleString('ru-RU', { minimumFractionDigits: min, maximumFractionDigits: Math.max(digits, min), useGrouping: false })
}

/** В пределы min…max и до digits знаков. */
export function clampNumberInput(v: number, b: NumberBounds) {
  const digits = b.digits ?? 0
  const rounded = Math.round(v * 10 ** digits) / 10 ** digits
  return Math.min(b.max ?? Infinity, Math.max(b.min ?? -Infinity, rounded))
}

/** Шаг кнопкой: от текущего (пусто — от min или 0) на step вверх (dir 1) или вниз (−1), в пределах. */
export function stepNumberInput(v: number | null, dir: 1 | -1, b: NumberBounds) {
  const step = b.step && b.step > 0 ? b.step : 1
  const start = v ?? b.min ?? 0
  // шаг считается в целых шагах — без хвостов вида 0,30000000000000004
  const scale = 10 ** Math.max(b.digits ?? 0, decimals(step))
  return clampNumberInput(Math.round(start * scale + dir * step * scale) / scale, { ...b, digits: Math.max(b.digits ?? 0, decimals(step)) })
}

function decimals(n: number) {
  const s = String(n)
  return s.includes('.') ? s.length - s.indexOf('.') - 1 : 0
}
