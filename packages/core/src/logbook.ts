// Журнал партии: виды записей и их проверка, итог по записям, фаза партии, конец и возврат варочного дня, план варки
// и рецепт партии. Правила — как у сервиса (service/app/brewery/logbook.py; end_day и reopen_day — brewday.py):
// API хранит и отдаёт, решает здесь. Время — unix-секунды.
//
// Фаза партии: варочный день (brewday) → брожение (fermenting) → разлито (packaged); вылитая (dumped) — с любой фазы.
// Варочный день кончается задачей дрожжей, «закончить» или «вылито», брошенный — сам через DAY_SPAN (daysteps.ts);
// удалили запись, которая его закончила, и другой такой нет, — день снова идёт. Начальная и конечная плотность, объём
// в ферментере — последние такие замеры, крепость — по ним. Брожение отсчитывается от задачи дрожжей, иначе — от конца
// варочного дня, если в плане есть брожение (нет плана — брожения не видно: это могла быть проверка на воде).
import { abvOf } from './beer'
import { withoutWatts } from './check'
import { DAY, dryHopDays } from './ferment'
import type { StageUntil } from './ferment'
import { HEATED } from './kinds'
import { heatWatts, programOf, wattsProblem, withWatts } from './program'
import { scaleRecipe } from './scale'
import type { Recipe, RecipeInput } from './schema'

/** Отказ по правилам журнала: текст — для человека, сервис отдаёт его как 400. */
export class BrewError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BrewError'
  }
}

export const MANUAL = 'manual'
export const DEVICE = 'device'
export const BREW_PHASES = ['brewday', 'fermenting', 'packaged', 'dumped'] as const
export type BrewPhase = (typeof BREW_PHASES)[number]
export const BREW_STATUSES = ['running', 'finished', 'stopped'] as const
export type BrewStatus = (typeof BREW_STATUSES)[number]

/** Виды записей журнала: замеры, вехи, заметка, переходы к этапу брожения и к шагу варочного дня. */
export const ENTRY_KINDS = [
  'mash_gravity', 'first_wort', 'preboil_gravity', 'og', 'gravity', 'fg', 'ph', 'preboil_volume', 'postboil_volume',
  'fermenter_volume', 'mash_temp', 'pitch_temp', 'temp', 'pitch', 'dry_hop', 'cold_crash', 'package', 'dumped', 'note',
  'stage', 'step',
] as const
type Kind = (typeof ENTRY_KINDS)[number]

type Unit = 'sg' | 'ph' | 'l' | 'c'
/** Замеры: вид → единица (плотность — SG, pH, объём — л, температура — °C: затора, сусла при задаче дрожжей, брожения). */
const MEASURES: Partial<Record<Kind, Unit>> = {
  mash_gravity: 'sg', first_wort: 'sg', preboil_gravity: 'sg', og: 'sg', gravity: 'sg', fg: 'sg',
  ph: 'ph',
  preboil_volume: 'l', postboil_volume: 'l', fermenter_volume: 'l',
  mash_temp: 'c', pitch_temp: 'c', temp: 'c',
}
const RANGES: Record<Unit, [number, number]> = { sg: [0.98, 1.2], ph: [2, 9], l: [0.1, 2000], c: [-5, 110] }
/** Переходы: stage — к этапу брожения по факту (номер в плане с нуля, первый начинается с дрожжами — от 1), step — к шагу
 *  варочного дня (номер с нуля). Номер у записи не меняется. */
const TRANSITIONS: Partial<Record<Kind, { low: number; missing: string }>> = {
  stage: { low: 1, missing: 'укажите номер этапа брожения' },
  step: { low: 0, missing: 'укажите номер шага варочного дня' },
}

export const ENTRY_TEXT_MAX = 2000
export const ENTRIES_MAX = 500
export const BREWS_LIST_MAX = 200
/** 2000-01-01: раньше варок не записывают. */
const EARLIEST = 946684800
/** Запас на часовые пояса: «сегодня» у пивовара может быть завтра по UTC. */
const AHEAD = DAY

const SUMMARY = ['og', 'fg', 'fermenter_volume'] as const        // из этих замеров — итог варки
const MARKS = ['pitch', 'package', 'dumped'] as const              // первая такая веха — начало брожения, розлив, вылито
/** Виды записей, из которых складывается итог партии (summaryOf) и её фаза: списку партий хватает только их. */
export const SUMMARY_KINDS: readonly string[] = [...SUMMARY, ...MARKS]
/** Эти вехи заканчивают варочный день. */
export const DAY_ENDS: readonly string[] = ['pitch', 'dumped']

export const isTransition = (kind: string) => kind === 'stage' || kind === 'step'

/** Запись по виду: у замера — значение в своих пределах, у перехода — целый номер, у заметки — текст; текст — до
 *  ENTRY_TEXT_MAX знаков, пустой — null. Не так — BrewError. */
export function checkEntry(kind: string, value: number | null | undefined, text: string | null | undefined) {
  if (!(ENTRY_KINDS as readonly string[]).includes(kind)) throw new BrewError('неизвестный вид записи')
  const k = kind as Kind
  const clean = (text ?? '').trim() || null
  if (clean && [...clean].length > ENTRY_TEXT_MAX) throw new BrewError(`текст длиннее ${ENTRY_TEXT_MAX} знаков — сократите`)
  const transition = TRANSITIONS[k]
  if (transition) {
    if (value == null || !Number.isInteger(value) || value < transition.low) throw new BrewError(transition.missing)
    return { value, text: clean }
  }
  const unit = MEASURES[k]
  if (!unit) {
    if (k === 'note' && !clean) throw new BrewError('напишите текст заметки')
    return { value: null, text: clean }
  }
  if (value == null) throw new BrewError('укажите значение замера')
  const [low, high] = RANGES[unit]
  if (!(low <= value && value <= high)) throw new BrewError('значение замера вне разумных пределов — проверьте единицы')
  return { value, text: clean }
}

/** Время из запроса: не указано — now; не раньше 2000 года и не позже завтрашнего дня (NaN и бесконечность — тоже
 *  отказ). what — что проверяем, для текста ошибки. */
export function checkAt(at: number | null | undefined, now: number, what = 'дата') {
  if (at == null) return now
  if (!Number.isFinite(at) || at < EARLIEST || at > now + AHEAD) throw new BrewError(`${what} — не раньше 2000 года и не в будущем`)
  return at
}

/** Итог по записям: последнее значение замеров OG, FG, объёма в ферментере и время первой задачи дрожжей, розлива и
 *  «вылито». */
export interface BrewTotals {
  og?: number | null
  fg?: number | null
  fermenter_volume?: number | null
  pitch?: number
  package?: number
  dumped?: number
}

/** Итог по записям (вид, значение, время) — по времени. */
export function summaryOf(rows: Iterable<{ kind: string; value: number | null; at: number }>): BrewTotals {
  const last: BrewTotals = {}
  for (const { kind, value, at } of rows) {
    if ((MARKS as readonly string[]).includes(kind)) {
      const mark = kind as (typeof MARKS)[number]
      last[mark] ??= at
    } else if ((SUMMARY as readonly string[]).includes(kind)) {
      last[kind as (typeof SUMMARY)[number]] = value
    }
  }
  return last
}

/** Где партия — одно правило для списка и страницы: вылито важнее «разлито», дальше — идёт ли варочный день. */
export function brewPhase(dayEndedAt: number | null, last: Pick<BrewTotals, 'package' | 'dumped'>): BrewPhase {
  if (last.dumped != null) return 'dumped'
  if (last.package != null) return 'packaged'
  return dayEndedAt == null ? 'brewday' : 'fermenting'
}

/** Начало и конец варочного дня партии. */
export interface DaySpan { startedAt: number; dayEndedAt: number | null }

/** Веха со временем at закончила варочный день: он кончился в её время, и это не время начала (записанная задним
 *  числом партия кончается в день начала). */
export function endedBy(b: DaySpan, at: number | null | undefined) {
  return at != null && b.dayEndedAt === at && at !== b.startedAt
}

/** Есть ли в плане брожение — этапы или сухое охмеление. */
export function hasFermentation(plan: Pick<BrewPlan, 'fermentation' | 'dryHops'> | null | undefined) {
  return !!(plan?.fermentation?.length || plan?.dryHops?.length)
}

/** Начало брожения: задача дрожжей, иначе конец варочного дня, если в плане есть брожение и день закончило не
 *  «вылито»; день ещё идёт или брожения нет — null. */
export function fermentStart(b: DaySpan, last: BrewTotals, plan: Pick<BrewPlan, 'fermentation' | 'dryHops'> | null | undefined) {
  if (last.pitch != null) return last.pitch
  return hasFermentation(plan) && !endedBy(b, last.dumped) ? b.dayEndedAt : null
}

/** Что про варочный день хранит партия: откуда, исход программы, конец дня и конец программы. */
export interface DayState extends DaySpan {
  source: string
  status: string
  endedAt: number | null
}
export type DayPatch = Partial<Pick<DayState, 'dayEndedAt' | 'status' | 'endedAt'>>

/** Варочный день позади с at — дальше брожение; у партии без пивоварни это и конец статуса. */
export function endDay(b: DayState, at: number): DayPatch {
  const patch: DayPatch = {}
  if (b.dayEndedAt == null) patch.dayEndedAt = at
  if (b.source === MANUAL && b.status === 'running') Object.assign(patch, { status: 'finished', endedAt: at })
  return patch
}

/** Варочный день снова идёт: удалили запись, которая закончила его в at. */
export function reopenDay(b: DayState, at: number): DayPatch {
  const patch: DayPatch = { dayEndedAt: null }
  if (b.source === MANUAL && b.status === 'finished' && b.endedAt === at) Object.assign(patch, { status: 'running', endedAt: null })
  return patch
}

/** Записали веху kind в at: дрожжи заданы или вылито — варочный день позади. null — партия не меняется. */
export function afterEntryAdded(b: DayState, kind: string, at: number): DayPatch | null {
  return DAY_ENDS.includes(kind) && b.dayEndedAt == null ? endDay(b, at) : null
}

/** Время записи kind поправили с from на to: если она закончила варочный день, его конец переезжает с ней (иначе
 *  её удаление день не вернёт), а конец статуса — если он был там же. null — партия не меняется. */
export function afterEntryMoved(b: DayState, kind: string, from: number, to: number): DayPatch | null {
  if (!DAY_ENDS.includes(kind) || !endedBy(b, from)) return null
  return b.endedAt === b.dayEndedAt ? { dayEndedAt: to, endedAt: to } : { dayEndedAt: to }
}

/** Удалили запись kind со временем at; others — время оставшихся записей, которые заканчивают день (DAY_ENDS). Она
 *  закончила варочный день: других нет — день снова идёт; есть — конец дня переезжает на самую раннюю из них (иначе
 *  день остался бы закрытым временем удалённой и не открылся бы и после удаления остальных). Записанная задним числом
 *  партия кончилась в день начала — её день не возвращается. null — партия не меняется. */
export function afterEntryRemoved(b: DayState, kind: string, at: number, others: readonly number[]): DayPatch | null {
  if (!DAY_ENDS.includes(kind) || !endedBy(b, at)) return null
  if (!others.length) return reopenDay(b, at)
  const next = Math.min(...others)
  return b.endedAt === b.dayEndedAt ? { dayEndedAt: next, endedAt: next } : { dayEndedAt: next }
}

// ── план варки и рецепт партии ────────────────────────────────────────────────

export interface PlanStage {
  name: string | null
  temp: number
  days: number
  until: StageUntil
  gravity: number | null
}
export interface DryHopGroup { day: number | null; gravity: number | null; items: string[] }

/** План варки — что задумано по рецепту партии: показатели, объём, эффективность, этапы брожения, сухое охмеление. */
export interface BrewPlan {
  og?: number | null
  fg?: number | null
  abv?: number | null
  volume?: number | null
  efficiency?: number | null
  fermentation?: PlanStage[] | null
  dryHops?: DryHopGroup[] | null
}

/** План варки по рецепту партии; ни показателей, ни брожения, ни сухого охмеления — плана нет (объём — ещё не план).
 *  Пустые поля в план не попадают. Этап без дней «по дням» — не этап. */
export function planOf(r: Pick<RecipeInput, 'targets' | 'batch' | 'fermentation' | 'hops'>): BrewPlan | null {
  const t = r.targets ?? {}
  const stages: PlanStage[] = (r.fermentation ?? [])
    .filter(st => st.days || (st.until ?? 'days') !== 'days')
    .map(st => ({ name: st.name ?? null, temp: st.temp, days: st.days || 0, until: st.until ?? 'days', gravity: st.gravity ?? null }))
  const dryHops = dryHopDays(r.hops ?? [])
  const og = t.og ?? null
  const fg = t.fg ?? null
  const plan: BrewPlan = {
    og, fg, abv: t.abv || abvOf(og, fg), volume: r.batch?.volume ?? null, efficiency: r.batch?.efficiency ?? null,
    fermentation: stages.length ? stages : null, dryHops: dryHops.length ? dryHops : null,
  }
  if (plan.og == null && !plan.fermentation && !plan.dryHops) return null
  return Object.fromEntries(Object.entries(plan).filter(([, v]) => v != null)) as BrewPlan
}

/** Оборудование, под которое считается рецепт партии. */
export interface BatchEquipment {
  kind: string
  volume: number | null
  efficiency: number | null
  evaporation: number | null
}

/** Рецепт партии: рецепт под объём и эффективность оборудования, с его испарением (по нему вода на варку), и мощностью
 *  ТЭНа на шагах программы (watts) и на нагреве до первой паузы (heat) — только для пивоварни; оборудования нет —
 *  как есть. Нагрев своей мощностью — лишний шаг программы: сверх maxSteps — отказ. Мощность из самого рецепта
 *  (сохранённого до того, как её убрали из рецептов) в партию не идёт. Не так — BrewError. */
export function batchRecipe(r: Recipe, e: BatchEquipment | null, watts?: number[] | null, heat?: number | null,
  maxSteps?: number | null): Recipe {
  if ((watts?.length || heat != null) && (!e || !(HEATED as string[]).includes(e.kind))) {
    throw new BrewError('мощность ТЭНа задают только для пивоварни')
  }
  if (!e) return withoutWatts(scaleRecipe(r, {}))
  const scaled = withoutWatts(scaleRecipe(r, { volume: e.volume, efficiency: e.efficiency }))
  const batch = { ...scaled, batch: { ...scaled.batch, evaporation: e.evaporation } }
  const problem = wattsProblem(batch, watts, heat)
  if (problem) throw new BrewError(problem)
  const out = withWatts(batch, watts, heat)
  const n = programOf(out).length
  if (maxSteps && heatWatts(out) != null && n > maxSteps) {
    throw new BrewError(`нагреву своей мощностью нет места: программа с ним — ${n} шагов, пивоварня помнит ${maxSteps}; `
      + 'задайте нагрев как у первой паузы')
  }
  return out
}

/** Название этапа плана по номеру (первый начинается с задачей дрожжей — от 1); такого нет — BrewError. */
export function stageName(plan: Pick<BrewPlan, 'fermentation'> | null | undefined, n: number) {
  const stages = plan?.fermentation ?? []
  const stage = n >= 1 ? stages[n] : undefined
  if (!stage) throw new BrewError('такого этапа в плане брожения нет')
  return stage.name || `Этап ${n + 1}`
}

/** Название шага варочного дня по номеру; такого нет — BrewError. */
export function stepName(steps: { name: string }[], n: number) {
  const step = n >= 0 ? steps[n] : undefined
  if (!step) throw new BrewError('такого шага в варочном дне нет')
  return step.name
}
