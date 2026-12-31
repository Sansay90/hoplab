// Помощники текстов по-русски, которые нужны расчётам: разделитель частей строки, числа, склонение, минуты.
// Остальное форматирование для экрана (время, температура, мощность) — у интерфейса.

/** Разделитель частей строки (U+2002 записан escape'ом: литералом он неотличим от пробела): «12 °C · до 6,0 °P · ~5 дн.». Пробелы вокруг точки — полукруглые, шире обычных:
 *  с обычными части сливаются (внутри частей те же пробелы). */
export const SEP = '\u2002·\u2002'

/** Число по-русски, с единицей: fmtNumber(5.25, 2, ' кг') → «5,25 кг»; нет значения — «—». */
export function fmtNumber(v: number | null | undefined, digits = 0, unit = '') {
  return v == null ? '—' : `${v.toLocaleString('ru-RU', { maximumFractionDigits: digits })}${unit}`
}

/** Число по-русски для текстов, как у сервиса (service/app/recipes/program.py, ru_num): 3,5; без digits — до шести
 *  значащих цифр, без разрядов и хвостовых нулей (75,25; 1000); digits — округлить и убрать хвостовые нули (13,4 из
 *  13,40). Одно правило для всех текстов, которые пишет сервис: сухое охмеление в плане, закладки, ошибки параметров. */
export function ruNum(v: number, digits?: number) {
  const s = digits == null ? String(Number(v.toPrecision(6))) : v.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '')
  return s.replace('.', ',')
}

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
