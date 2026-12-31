// Шаги варочного дня из рецепта партии, где партия сейчас и таймеры шагов для варки без пивоварни. Правила — как у
// сервиса (service/app/brewery/brewday.py): API отдаёт шаги и текущий шаг, планировщик зовёт таймеры. Что приготовить
// на шаге и живой шаг пивоварни — brewday.ts. Время — unix-секунды.
//
// Варка в кастрюле и на автоматике не отличается ничем, кроме автоматики, — шаги одни: подготовка → нагрев до первой
// паузы → засыпать солод → паузы затирания → промывка → кипячение с закладками → охлаждение → задать дрожжи.
// Текущий шаг — последний по времени переход: запись пивовара «step» или шаг программы пивоварни по её событиям.
// Таймер только напоминает (конец паузы, закладка на кипячении), если к шагу перешёл пивовар сам: программа
// пивоварни напоминает сама. Брошенный варочный день кончается через DAY_SPAN после начала.
import type { BrewDayStep } from './brewday'
import { ruNum } from './format'
import { additionSlots, heatWatts } from './program'
import type { RecipeInput } from './schema'

/** Столько после начала варки день без дрожжей ещё считается идущим, с. */
export const DAY_SPAN = 36 * 3600
/** Таймер варочного дня опоздал больше чем на столько (сервис стоял) — молча пропускается, с. */
export const BREWDAY_LATE = 2 * 3600
/** События пивоварни, по которым видно её шаг. */
export const PROGRESS_EVENTS = ['step', 'alert', 'alertCleared', 'end'] as const
/** Подсказка пивоварни → шаг варочного дня. */
const ALERT_STEPS: Record<string, BrewDayStep['kind']> = { malt: 'mash_in', mashEnd: 'sparge' }

/** Шаг из рецепта партии; own — у программы свой шаг «Нагрев» (нагрев своей мощностью), паузы в ней со второго шага. */
export type RecipeStep = Omit<BrewDayStep, 'at' | 'temp' | 'minutes' | 'watts'> & {
  temp: number | null
  minutes: number | null
  watts: number | null
  own?: boolean
}

type StepsSource = Pick<RecipeInput, 'mash' | 'heat' | 'boil' | 'fermentation' | 'hops' | 'miscs' | 'fermentables'>

/** Шаги варочного дня из рецепта партии. measures — замеры шага: pH — на первой паузе (после засыпи он
 *  устанавливается 10–15 мин), плотность затора — на каждой паузе (ход осахаривания), температура затора — на засыпи,
 *  если её не пишет пивоварня сама (automated). */
export function stepsOf(r: StepsSource, automated = false): RecipeStep[] {
  const mash = r.mash ?? []
  const first = mash[0]
  const chillTo = (r.fermentation ?? []).find(st => st.temp != null)?.temp ?? null
  type Draft = Pick<RecipeStep, 'kind' | 'name' | 'own'> & Partial<Pick<RecipeStep, 'temp' | 'minutes' | 'watts' | 'measures' | 'additions'>>
  const steps: Draft[] = [{ kind: 'prepare', name: 'Подготовка' }]
  if (first) {
    const heat = heatWatts(r)
    steps.push({ kind: 'heat', name: 'Нагрев', temp: first.temp, watts: heat ?? first.watts ?? null, ...(heat != null ? { own: true } : {}) })
    steps.push({ kind: 'mash_in', name: 'Засыпать солод', measures: automated ? [] : ['mash_temp'] })
  }
  mash.forEach((st, i) => steps.push({
    kind: 'rest', name: st.name || `Пауза ${i + 1}`, temp: st.temp, minutes: st.minutes, watts: st.watts ?? null,
    measures: i === 0 ? ['ph', 'mash_gravity'] : ['mash_gravity'],
  }))
  if (first) steps.push({ kind: 'sparge', name: 'Промывка', measures: ['first_wort', 'preboil_volume', 'preboil_gravity'] })
  if (r.boil) {
    steps.push({
      kind: 'boil', name: 'Кипячение', minutes: r.boil.minutes, watts: r.boil.watts ?? null,
      additions: additionSlots(r).map(s => ({ minutes: s.minutes, label: s.label })),
    })
  }
  steps.push({ kind: 'chill', name: 'Охлаждение', temp: chillTo, measures: ['og', 'fermenter_volume'] })
  steps.push({ kind: 'pitch', name: 'Задать дрожжи', measures: ['pitch_temp'] })
  return steps.map((s, i) => ({
    temp: null, minutes: null, watts: null, measures: [], additions: [], ...s, index: i, key: `${s.kind}-${i}`,
  }))
}

/** Событие пивоварни: когда, вид, данные. */
export interface DeviceEventFact { at: number; kind: string; data?: Record<string, unknown> | null }
/** Запись журнала: когда, вид, значение. */
export interface EntryFact { at: number; kind: string; value?: number | null }

type StepRef = Pick<RecipeStep, 'index' | 'kind'> & { own?: boolean }

/** [{когда, номер шага}] по событиям программы пивоварни (по времени). Программа — паузы затирания, затем кипячение
 *  (program.ts): её шаг 1 — нагрев до первой паузы, шаг k — k-я пауза, после пауз — кипячение; у нагрева свой шаг
 *  (own у шага «Нагрев») — паузы сдвинуты на один; подсказка «солод» — засыпь, её подтверждение — первая пауза;
 *  «конец затирания» — промывка; программа закончена — охлаждение. */
export function brewerySteps(steps: StepRef[], events: DeviceEventFact[]) {
  const first = new Map<string, number>()
  for (const s of steps) if (!first.has(s.kind)) first.set(s.kind, s.index)
  const rests = steps.filter(s => s.kind === 'rest').map(s => s.index)
  const offset = steps.some(s => s.own) ? 1 : 0
  const out: { at: number; index: number }[] = []
  let alert: unknown = null
  for (const { at, kind, data } of events) {
    let index: number | undefined
    if (kind === 'step' && data?.step) {
      const k = Math.trunc(Number(data.step)) - offset                 // номер паузы; свой шаг нагрева — 0
      if (k > rests.length) index = first.get('boil')
      else if (k < 1 || (k === 1 && !offset)) index = first.has('heat') ? first.get('heat') : rests[0]
      else index = rests[k - 1]
    } else if (kind === 'alert') {
      alert = data?.alert ?? null
      const step = typeof alert === 'string' ? ALERT_STEPS[alert] : undefined
      index = step && first.get(step)
    } else if (kind === 'alertCleared') {
      if (alert === 'malt') index = rests[0]
      alert = null
    } else if (kind === 'end') {
      index = first.get('chill')
    }
    if (index != null) out.push({ at, index })
  }
  return out
}

/** Где партия: текущий шаг, {шаг: когда начат} и перешёл ли к текущему пивовар сам. entries — записи журнала, events —
 *  события пивоварни, всё по времени. Подготовка — с начала варки; дрожжи заданы — все шаги позади, текущий — последний. */
export function progress(steps: StepRef[], started: number, entries: EntryFact[], events: DeviceEventFact[] = []) {
  const starts = new Map<number, number>()
  if (!steps.length) return { current: 0, starts, manual: false }
  const moves = entries
    .filter(e => e.kind === 'step' && e.value != null && Math.trunc(e.value) >= 0 && Math.trunc(e.value) < steps.length)
    .map(e => ({ at: e.at, index: Math.trunc(e.value!), byBrewer: true }))
  moves.push(...brewerySteps(steps, events).map(m => ({ ...m, byBrewer: false })))
  let current = 0
  let manual = true
  starts.set(0, started)
  for (const m of moves.toSorted((a, b) => a.at - b.at)) {
    current = m.index
    manual = m.byBrewer
    starts.set(m.index, m.at)
  }
  const pitch = entries.find(e => e.kind === 'pitch')
  if (pitch) {
    current = steps.length - 1
    manual = true
    starts.set(current, pitch.at)
  }
  return { current, starts, manual }
}

/** Напоминание: ключ (один раз на партию), когда, заголовок и текст; silent — отметить без уведомления. */
export interface Reminder { key: string; at: number; title: string; text: string; silent?: boolean }

/** Напоминания текущего шага, начатого в started: конец паузы или кипячения, закладки на кипячении (ключи step-N,
 *  add-N-M) — по времени. */
export function stepSchedule(steps: Pick<RecipeStep, 'kind' | 'name' | 'temp' | 'minutes' | 'additions'>[], index: number,
  started: number | null | undefined): Reminder[] {
  const step = steps[index]
  if (started == null || !step) return []
  const out: Reminder[] = []
  const minutes = step.minutes
  if (step.kind === 'boil' && minutes) {
    for (const a of step.additions) {
      if (a.minutes < 0 || a.minutes > minutes) continue
      const when = a.minutes === minutes ? 'в начале кипячения' : a.minutes === 0 ? 'в конце кипячения' : `за ${a.minutes} мин до конца`
      out.push({ key: `add-${index}-${a.minutes}`, at: started + (minutes - a.minutes) * 60, title: `Закладка: ${a.label}`, text: when })
    }
    out.push({ key: `step-${index}`, at: started + minutes * 60, title: 'Кипячение закончено', text: 'Дальше — охлаждение, замеры OG и объёма' })
  } else if (minutes) {
    const next = steps[index + 1]
    const temp = next?.temp != null ? ` ${ruNum(next.temp, 1)} °C` : ''
    out.push({
      key: `step-${index}`, at: started + minutes * 60, title: `${step.name} — ${minutes} мин прошло`,
      text: next ? `Дальше — ${next.name}${temp}` : '',
    })
  }
  return out.toSorted((a, b) => a.at - b.at)
}

/** Таймеры идущего варочного дня: напоминания текущего шага, если к нему перешёл пивовар сам (программа пивоварни
 *  напоминает сама). */
export function dayTimers(steps: RecipeStep[], started: number, entries: EntryFact[], events: DeviceEventFact[] = []) {
  const { current, starts, manual } = progress(steps, started, entries, events)
  return manual ? stepSchedule(steps, current, starts.get(current)) : []
}

/** Ближайший срок ещё не отработанного напоминания позже now; null — ждать обычного прохода. */
export function nextReminderAt(items: Reminder[], done: ReadonlySet<string>, now: number) {
  const times = items.filter(r => r.at > now && !done.has(r.key)).map(r => r.at)
  return times.length ? Math.min(...times) : null
}

/** Что сделать с напоминаниями в now: remember — все пришедшие и ещё не отработанные ключи (отметить), notify — те из
 *  них, о которых сказать: не молча и не позже late после срока (варку записали задним числом или сервис стоял —
 *  старое молча пропускается). */
export function dueReminders(items: Reminder[], done: ReadonlySet<string>, now: number, late: number) {
  const fresh = items.filter(r => r.at <= now && !done.has(r.key))
  return { remember: fresh.map(r => r.key), notify: fresh.filter(r => !r.silent && now - r.at <= late) }
}
