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

/** Округление до digits знаков — одно правило для показа и для значения: по десятичной записи числа (как его
 *  видит человек), половина — от нуля, как у Intl.NumberFormat: −0,15 → −0,2; 1,005 → 1,01; 2,5 → 3. Через
 *  Math.round(v * 10^n) так не выходит: 1,005 · 100 = 100,49999…, а Math.round(−1,5) = −1. */
export function roundNumberInput(v: number, digits = 0) {
  if (!Number.isFinite(v)) return v
  const abs = Math.abs(v)
  // сдвиг запятой в десятичной записи, без двоичных хвостов; у очень малых и больших чисел запись с «e» — там хвосты
  // не важны, хватает умножения
  const r = String(abs).includes('e')
    ? Math.round(abs * 10 ** digits) / 10 ** digits
    : Number(`${Math.round(Number(`${abs}e${digits}`))}e-${digits}`)
  return v < 0 && r !== 0 ? -r : r
}

/** Число → текст поля по-русски, без разрядных пробелов: 5.25 → «5,25»; null — пусто. fixed — знаков после
 *  запятой не меньше: плотность 1.05 → «1,050» (digits 3, fixed 3), калибровка 0 → «0,0» (fixed 1). Округляет так
 *  же, как значение (roundNumberInput): что видно в поле, то и сохранится. */
export function formatNumberInput(v: number | null | undefined, digits = 0, fixed = 0) {
  if (v == null || !Number.isFinite(v)) return ''
  const min = Math.max(0, fixed)
  const max = Math.max(digits, min)
  return roundNumberInput(v, max).toLocaleString('ru-RU', { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: false })
}

/** В пределы min…max и до digits знаков. */
export function clampNumberInput(v: number, b: NumberBounds) {
  return Math.min(b.max ?? Infinity, Math.max(b.min ?? -Infinity, roundNumberInput(v, b.digits ?? 0)))
}

/** Шаг кнопкой: от текущего (пусто — от min или 0) на step вверх (dir 1) или вниз (−1), в пределах. */
export function stepNumberInput(v: number | null, dir: 1 | -1, b: NumberBounds) {
  const step = b.step && b.step > 0 ? b.step : 1
  const start = v ?? b.min ?? 0
  // округление до знаков шага (или digits, если их больше) снимает хвосты вида 0,30000000000000004
  return clampNumberInput(start + dir * step, { ...b, digits: Math.max(b.digits ?? 0, decimals(step)) })
}

function decimals(n: number) {
  const s = String(n)
  return s.includes('.') ? s.length - s.indexOf('.') - 1 : 0
}
