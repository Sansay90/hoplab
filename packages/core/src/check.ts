// Проверка и подготовка рецепта к сохранению на сервере (service/app/recipes/program.py: without_watts, check_boil_items,
// check_program; calc.py: targets). Тексты ошибок — для человека; сам отказ (400) бросает сервис.
import { calcRecipe } from './calc'
import type { Limits, ProgramSource, ProgramStep } from './program'
import { additionSlots, deviceTimers, HEAT_MINUTES, heatWatts, programOf } from './program'
import type { Recipe, RecipeInput } from './schema'

/** Рецепт без мощности ТЭНа: она — свойство пивоварни, а не пива, её задают у партии при «Сварить». */
export function withoutWatts(r: Recipe): Recipe {
  return {
    ...r,
    mash: r.mash.map(s => ({ ...s, watts: null })),
    heat: null,
    boil: r.boil && { ...r.boil, watts: null },
  }
}

export type SavedTargets = Partial<Record<'og' | 'fg' | 'ibu' | 'ebc' | 'abv', number>>

/** Показатели для сохранения в рецепте: только те, что удалось посчитать (крошечный объём даёт бесконечность). */
export function targetsOf(r: Parameters<typeof calcRecipe>[0]): SavedTargets {
  const calc = calcRecipe(r)
  const out: SavedTargets = {}
  for (const key of ['og', 'fg', 'ibu', 'ebc', 'abv'] as const) {
    const value = calc[key]
    if (value != null && Number.isFinite(value)) out[key] = value
  }
  return out
}

/** Что не так с закладкой на кипячении (без времени, не влезает в кипячение, кипячения нет) — иначе она молча выпала
 *  бы из программы; null — всё в порядке. Хмель и добавки без `use` — на кипячении, засыпь без `use` — в заторе. */
export function checkBoilItems(r: Pick<RecipeInput, 'boil' | 'hops' | 'miscs' | 'fermentables'>): string | null {
  const sources = [
    ...(r.hops ?? []).map(src => ({ src, use: src.use ?? 'boil' })),
    ...(r.miscs ?? []).map(src => ({ src, use: src.use ?? 'boil' })),
    ...(r.fermentables ?? []).map(src => ({ src, use: src.use ?? 'mash' })),
  ]
  for (const { src, use } of sources) {
    if (use !== 'boil') continue
    const name = src.name || 'закладка'
    if (!r.boil) return `«${name}» — на кипячении, а кипячения в программе нет`
    if (src.minutes == null) return `«${name}»: укажите, за сколько минут до конца кипячения`
    if (src.minutes < 0 || src.minutes > r.boil.minutes) return `«${name}» за ${src.minutes} мин — кипячение длится ${r.boil.minutes} мин`
  }
  return null
}

/** Шаг программы для пивоварни: мощность у партии на пивоварне есть, у рецепта — нет. */
type StepToCheck = Pick<ProgramStep, 'temp' | 'minutes' | 'boil'> & { watts: number | null }

/** Примут ли пивоварня с ограничениями l такие шаги и столько времён закладок (timers); null — примет (check_program
 *  в program.py). */
export function checkSteps(steps: StepToCheck[], timers: number, l: Limits): string | null {
  if (!steps.length) return 'в рецепте нет программы: ни пауз, ни кипячения'
  if (steps.length > l.maxSteps) return `шагов должно быть 1…${l.maxSteps}, а не ${steps.length}`
  const stepWatts = l.wattsStep || 1
  for (const [i, s] of steps.entries()) {
    const k = i + 1
    if (!s.boil && !(l.minTemp <= s.temp && s.temp <= l.maxTemp)) return `шаг ${k}: температура ${s.temp} вне ${l.minTemp}…${l.maxTemp} °C`
    if (s.minutes < 1) return `шаг ${k}: длительность ${s.minutes} мин`
    const w = s.watts
    if (w != null && (w < l.minWatts || (l.maxWatts && w > l.maxWatts) || w % stepWatts)) {
      return `шаг ${k}: мощность ${w} W — нужно ${l.minWatts}…${l.maxWatts || '∞'} кратно ${stepWatts}`
    }
  }
  if (timers > l.maxAdditions) return `больше ${l.maxAdditions} времён закладок на кипячении`
  return null
}

/** Примет ли пивоварня с ограничениями l программу рецепта; null — примет. Окончательно программу проверяет агент,
 *  когда записывает её в пивоварню. */
export function checkProgram(r: ProgramSource, l: Limits): string | null {
  return checkSteps(programOf(r), deviceTimers(r).length, l)
}

/** Температура кипячения в программе для агента (BOIL_TEMP в program.py): метку пивоварни ставит агент. */
const BOIL_TEMP = 100

/** Программа для агента (agent/README.md, «Протокол»; build_program и Brewery.program у Python): шаги, минуты
 *  таймеров пивоварни и что класть по каждому; brewId — партия («Сварить»): запущенная программа пойдёт варкой в неё.
 *  Шагу без мощности (партию сварили без неё) — потолок модели; потолок неизвестен или пивоварня программу не
 *  примет — { error } с текстом для человека. */
export interface DeviceProgram {
  recipeId: string
  brewId: string | null
  name: string
  steps: { name: string | null; temp: number; minutes: number; watts: number; boil: boolean }[]
  timers: number[]
  slots: ReturnType<typeof additionSlots>
}

export function deviceProgram(recipeId: string, r: ProgramSource & Pick<RecipeInput, 'name'>, brewId: string | null,
  l: Limits): { error: string } | { program: DeviceProgram } {
  const boilProblem = checkBoilItems(r)
  if (boilProblem) return { error: boilProblem }
  const mash = r.mash ?? []
  const steps = mash.map(s => ({ name: s.name ?? null, temp: s.temp, minutes: s.minutes, watts: s.watts ?? null, boil: false }))
  const heat = heatWatts(r)
  if (heat != null) steps.unshift({ name: 'Нагрев', temp: mash[0]!.temp, minutes: HEAT_MINUTES, watts: heat, boil: false })
  if (r.boil) steps.push({ name: 'Кипячение', temp: BOIL_TEMP, minutes: r.boil.minutes, watts: r.boil.watts ?? null, boil: true })
  if (steps.some(s => s.watts == null) && !l.maxWatts) return { error: 'мощность ТЭНа не задана, а потолок мощности пивоварни ещё неизвестен' }
  const filled = steps.map(s => ({ ...s, watts: s.watts ?? l.maxWatts! }))
  const timers = deviceTimers(r)
  const problem = checkSteps(filled, timers.length, l)
  if (problem) return { error: problem }
  return { program: { recipeId, brewId, name: r.name || '', steps: filled, timers, slots: additionSlots(r) } }
}

/** Что не так с рецептом при сохранении: название (не пустое и не из одних пробелов), закладки, затем программа
 *  (рецепт без программы сохранить можно — черновик, импорт; загрузить в пивоварню нельзя). null — можно сохранять.
 *  Схема рецепта пустое название пропускает: по ней же читаются сохранённые раньше документы. */
export function checkRecipe(r: Pick<RecipeInput, 'name' | 'boil' | 'hops' | 'miscs' | 'fermentables' | 'mash' | 'heat'>, l: Limits): string | null {
  if (!r.name.trim()) return 'нужно название рецепта'
  return checkBoilItems(r) ?? (programOf(r).length ? checkProgram(r, l) : null)
}
