// Помощники текстов по-русски, которые нужны расчётам: разделитель частей строки, числа, склонение, минуты.
// Остальное форматирование для экрана (время, температура, мощность) — у интерфейса.

/** Разделитель частей строки (U+2002 записан escape'ом: литералом он неотличим от пробела): «12 °C · до 6,0 °P · ~5 дн.». Пробелы вокруг точки — полукруглые, шире обычных:
 *  с обычными части сливаются (внутри частей те же пробелы). */
export const SEP = '\u2002·\u2002'

/** Число по-русски, с единицей: fmtNumber(5.25, 2, ' кг') → «5,25 кг»; нет значения — «—». */
export function fmtNumber(v: number | null | undefined, digits = 0, unit = '') {
  return v == null ? '—' : `${v.toLocaleString('ru-RU', { maximumFractionDigits: digits })}${unit}`
}

/** Точное десятичное значение |v| (конечного double): digits — цифры целого числа, scale — сколько из них после
 *  запятой. Каждый double — двоичная дробь m·2^e, у неё конечная десятичная запись: m·5^(−e) / 10^(−e). */
function exactDecimal(v: number) {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, Math.abs(v))
  const bits = view.getBigUint64(0)
  const exp = Number((bits >> 52n) & 0x7FFn)
  const frac = bits & ((1n << 52n) - 1n)
  const m = exp === 0 ? frac : frac | (1n << 52n)
  const e = exp === 0 ? -1074 : exp - 1075
  return e >= 0 ? { int: m << BigInt(e), scale: 0 } : { int: m * 5n ** BigInt(-e), scale: -e }
}

/** Целое int / 10^drop, округлённое к ближайшему, ровно посередине — к чётному (как round() и формат у Python). */
function roundHalfEven(int: bigint, drop: number) {
  if (drop <= 0) return int * 10n ** BigInt(-drop)
  const div = 10n ** BigInt(drop)
  const q = int / div
  const twice = (int % div) * 2n
  return twice > div || (twice === div && q % 2n === 1n) ? q + 1n : q
}

/** «12345» и запятая перед последними scale цифрами: «123,45»; scale 0 — без запятой. */
function withPoint(digits: string, scale: number) {
  if (scale <= 0) return digits
  const padded = digits.padStart(scale + 1, '0')
  return `${padded.slice(0, -scale)}.${padded.slice(-scale)}`
}

/** f"{v:.{digits}f}" у Python: округление точного значения к ближайшему, ровно посередине — к чётному (62.25 → 62.2;
 *  toFixed у JS дал бы 62.3). */
function pyFixed(v: number, digits: number) {
  const { int, scale } = exactDecimal(v)
  const sign = v < 0 || Object.is(v, -0) ? '-' : ''
  return sign + withPoint(roundHalfEven(int, scale - digits).toString(), digits)
}

/** f"{v:g}" у Python: шесть значащих цифр (округление — как у pyFixed), без хвостовых нулей; порядок меньше −4 или от
 *  шести — экспонентой (1e-05, 1.23457e+06). */
function pyG(v: number) {
  if (v === 0) return Object.is(v, -0) ? '-0' : '0'
  const P = 6
  const sign = v < 0 ? '-' : ''
  const { int, scale } = exactDecimal(v)
  const digits = int.toString()
  let exponent = digits.length - scale - 1                       // порядок старшей цифры
  let mantissa = roundHalfEven(int, digits.length - P).toString() // P значащих цифр
  if (mantissa.length > P) {                                     // 999999.5 → 1000000: порядок вырос
    mantissa = mantissa.slice(0, P)
    exponent += 1
  }
  const trim = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s)
  if (exponent < -4 || exponent >= P) {
    const body = trim(`${mantissa[0]}.${mantissa.slice(1)}`)
    const pow = Math.abs(exponent).toString().padStart(2, '0')
    return `${sign}${body}e${exponent < 0 ? '-' : '+'}${pow}`
  }
  return sign + trim(withPoint(mantissa, P - 1 - exponent))
}

/** Число по-русски для текстов — ровно как у сервиса (service/app/recipes/program.py, ru_num): без digits — f"{v:g}"
 *  (шесть значащих цифр, без разрядов и хвостовых нулей: 75,25; 1000; 1e-05); digits — round(v, digits) и хвостовые нули
 *  прочь (13,4 из 13,40; 62,25 → 62,2 — ровно посередине к чётному, как у Python). Одно правило для всех текстов,
 *  которые пишет сервис: сухое охмеление в плане, закладки, таймеры шагов, ошибки параметров. digits = 0 — без
 *  обрезки нулей (у Python здесь ошибка: 100 → «1»; таких вызовов нет). Общие примеры — shared/format-cases.json. */
export function ruNum(v: number, digits?: number) {
  const s = digits == null ? pyG(v) : digits > 0 ? pyFixed(v, digits).replace(/0+$/, '').replace(/\.$/, '') : pyFixed(v, 0)
  return s.replace('.', ',')
}

/** Число по-русски с ровно digits знаками после запятой — как f"{v:.{digits}f}" у Python (хвостовые нули остаются:
 *  6,0; ровно посередине — к чётному). Нужно текстам сервиса, где знаков столько же, сколько на сайте (плотность). */
export const ruFixed = (v: number, digits: number) => pyFixed(v, digits).replace('.', ',')

/** Слово по числу: plural(3, 'шаг', 'шага', 'шагов') → «шага». */
export function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}

/** Минуты → «1 ч 10 мин» / «45 мин». */
export function fmtMinutes(min: number) {
  const h = Math.floor(min / 60)
  const m = min % 60
  if (!h) return `${m} мин`
  return m ? `${h} ч ${m} мин` : `${h} ч`
}
