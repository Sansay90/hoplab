// Смысл журнала варок (спецификация — service/app/brewery/logbook.py): партии пивовара — с пивоварни и записанные
// вручную, в каждой — лента записей. Правила (проверка записей, фаза, конец и возврат варочного дня, план и рецепт
// партии, шаги дня) — в @hoplab/core: logbook.ts и daysteps.ts; здесь — права, ошибки и порядок.
//
// «Сварить» заводит партию по рецепту, который видно (свой или опубликованный): сегодня — варочный день идёт, задним
// числом — уже сварено. У партии — рецепт партии (рецепт под объём и эффективность оборудования на момент варки, с его
// испарением и мощностью ТЭНа для пивоварни: правка оригинала его не трогает) и план по нему. Варку видит и ведёт только
// её пивовар; чужая и мусорный id — NotFound.
import {
  abvOf, afterEntryAdded, afterEntryMoved, afterEntryRemoved, batchRecipe, BrewError, brewPhase, checkAt, checkEntry, DAY_ENDS,
  endDay, ENTRIES_MAX, fermentStart, isSystem, isTransition, MANUAL, planOf, progress, recipeSchema, stageName, stepName, stepsOf,
  summaryOf,
} from '@hoplab/core'
import type { BrewTotals, DayPatch, DayState, Limits, Recipe } from '@hoplab/core'
import { canManageBrew } from '../../access'
import type { Viewer } from '../../auth'
import type { Deps } from '../../deps'
import { controlledDevice, mainEquipment, ownEquipment } from '../../equipment'
import { Conflict, Invalid, NotFound } from '../../errors'
import { parseId } from '../../ids'
import { DEFAULT_LIMITS, dropNulls, recipeForBrew } from '../../recipes'
import * as q from './queries'
import type { BrewPatch, BrewRow, BrewSummaryRow, EntryRow } from './queries'
import { brewPlanSchema, deviceRecipeSchema, storedLimitsSchema } from './schemas'
import type { BrewDetail, BrewIn, BrewPlanView, BrewSummary, EntryEdit, EntryIn, EntryOut, ListQuery } from './schemas'

type Store = Pick<Deps, 'db'>

const NOT_FOUND = 'варка не найдена'
const SUMMARY_KINDS = ['og', 'fg', 'fermenter_volume', 'pitch', 'package', 'dumped'] as const

const unix = (date: Date) => date.getTime() / 1000
const unixOrNull = (date: Date | null) => (date ? unix(date) : null)
const fromUnix = (seconds: number) => new Date(Math.round(seconds * 1000))
const nowUnix = () => Date.now() / 1000

/** Правило журнала не пустило — 400 с его текстом. */
function checked<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof BrewError) throw new Invalid(e.message)
    throw e
  }
}

/** План из базы — по схеме (у старых планов этапы без условия — по дням); не разобрался — плана нет. */
function planFrom(row: Pick<BrewRow, 'plan'>): BrewPlanView | null {
  const parsed = brewPlanSchema.safeParse(row.plan)
  return row.plan && parsed.success ? parsed.data : null
}

/** Рецепт партии из базы — по схеме рецепта (недостающее — по умолчанию); не разобрался — нет рецепта партии. */
function batchFrom(row: Pick<BrewRow, 'batchRecipe'>): Recipe | null {
  const parsed = recipeSchema.safeParse(row.batchRecipe)
  return row.batchRecipe && parsed.success ? parsed.data : null
}

/** Что про варочный день знают правила core — в unix-секундах. */
export function dayStateOf(b: Pick<BrewRow, 'source' | 'status' | 'startedAt' | 'dayEndedAt' | 'endedAt'>): DayState {
  return { source: b.source, status: b.status, startedAt: unix(b.startedAt), dayEndedAt: unixOrNull(b.dayEndedAt), endedAt: unixOrNull(b.endedAt) }
}

/** Решение core о партии → колонки. */
export function patchOf(patch: DayPatch | null): BrewPatch | null {
  if (!patch) return null
  const out: BrewPatch = {}
  if (patch.dayEndedAt !== undefined) out.dayEndedAt = patch.dayEndedAt === null ? null : fromUnix(patch.dayEndedAt)
  if (patch.endedAt !== undefined) out.endedAt = patch.endedAt === null ? null : fromUnix(patch.endedAt)
  if (patch.status !== undefined) out.status = patch.status
  return out
}

function summaryView(b: BrewSummaryRow, last: BrewTotals, entries: number, equipmentName: string | null): BrewSummary {
  const og = last.og ?? null
  const fg = last.fg ?? null
  const startedAt = unix(b.startedAt)
  const dayEndedAt = unixOrNull(b.dayEndedAt)
  return {
    id: b.id, name: b.name, status: b.status as BrewSummary['status'], phase: brewPhase(dayEndedAt, last), manual: b.source === MANUAL,
    recipeId: b.recipeId, equipment: b.equipmentId && equipmentName ? { id: b.equipmentId, name: equipmentName } : null,
    startedAt, endedAt: unixOrNull(b.endedAt), energyWh: b.energyWh,
    og, fg, abv: abvOf(og, fg), volume: last.fermenter_volume ?? null,
    // день ещё идёт — брожение впереди; вылили в варочный день, без дрожжей, — брожения не было
    fermentStart: fermentStart({ startedAt, dayEndedAt }, last, planFrom(b)),
    packagedAt: last.package ?? null, dumpedAt: last.dumped ?? null, entries,
  }
}

const entryView = (e: EntryRow): EntryOut => ({ id: e.id, at: unix(e.at), kind: e.kind as EntryOut['kind'], value: e.value, text: e.text })

/** Своя партия по id из адреса; чужая, мусорный id или нет такой — NotFound. */
async function ownBrew(deps: Store, viewer: Viewer, bid: string) {
  const id = parseId(bid)
  const found = id ? await q.brewById(deps.db, id) : null
  if (!found || !canManageBrew(viewer, found)) throw new NotFound(NOT_FOUND)
  return found
}

// ── партии ────────────────────────────────────────────────────────────────────

/** Свои партии, новые первыми; recipe — только по этому рецепту (мусорный id — пусто), phase — только в этой фазе. */
export async function listBrews(deps: Store, viewer: Viewer, query: ListQuery): Promise<BrewSummary[]> {
  let recipeId: string | undefined
  if (query.recipe) {
    const id = parseId(query.recipe)
    if (!id) return []
    recipeId = id
  }
  const rows = await q.listBrews(deps.db, viewer.id, { recipeId, phase: query.phase, limit: query.limit })
  const ids = rows.map(b => b.id)
  const used = [...new Set(rows.flatMap(b => (b.equipmentId ? [b.equipmentId] : [])))]
  const [counts, measures, names] = await Promise.all([
    q.entryCounts(deps.db, ids), q.entriesOfKinds(deps.db, ids, SUMMARY_KINDS), q.equipmentNames(deps.db, used),
  ])
  const byBrew = new Map<string, { kind: string; value: number | null; at: number }[]>()
  for (const m of measures) byBrew.set(m.brewId, [...(byBrew.get(m.brewId) ?? []), { kind: m.kind, value: m.value, at: unix(m.at) }])
  return rows.map(b => summaryView(b, summaryOf(byBrew.get(b.id) ?? []), counts.get(b.id) ?? 0,
    b.equipmentId ? names.get(b.equipmentId) ?? null : null))
}

/** Партия: рецепт партии, план, шаги варочного дня и где она сейчас, записи журнала и события пивоварни. */
export async function getBrew(deps: Store, viewer: Viewer, bid: string): Promise<BrewDetail> {
  const b = await ownBrew(deps, viewer, bid)
  const [entries, events, eq] = await Promise.all([
    q.entriesOf(deps.db, b.id), q.eventsOf(deps.db, b.id), b.equipmentId ? q.equipmentOf(deps.db, b.equipmentId) : null,
  ])
  const facts = entries.map(e => ({ kind: e.kind, value: e.value, at: unix(e.at) }))
  const snapshot = batchFrom(b)
  // температуру затора пишет пивоварня, когда программа этой партии шла в ней (тогда показания идут в партию), —
  // ручного замера нет; уже записанный замер остаётся на своём шаге
  const automated = (b.deviceId !== null || b.source !== MANUAL) && !entries.some(e => e.kind === 'mash_temp')
  const steps = snapshot ? stepsOf(snapshot, automated) : []
  const { current, starts } = progress(steps, unix(b.startedAt), facts,
    events.map(e => ({ at: unix(e.at), kind: e.kind, data: e.data })))
  const program = b.program ? deviceRecipeSchema.safeParse(b.program) : null
  return {
    ...summaryView(b, summaryOf(facts), entries.length, eq?.name ?? null),
    recipe: program?.success ? program.data : null,
    snapshot,
    plan: planFrom(b),
    brewDay: steps.map(st => ({ ...st, at: starts.get(st.index) ?? null })),            // own схема ответа отбросит
    currentStep: current,
    events: events.map(e => ({ ...e.data, kind: e.kind, text: e.text, at: unix(e.at) }) as BrewDetail['events'][number]),
    entries: entries.map(entryView),
  }
}

/** Температура партии с пивоварни: [unix-время, °C, цель °C] по времени. Пока сусло в котле — её и показания её
 *  пивоварни вне программы (после конца программы — охлаждение, до неё — нагрев рукой). Сусло ушло в ферментер —
 *  переход к «Задать дрожжи» или дрожжи заданы, конец дня — дальше котёл не её (в нём уже следующая вода). */
export async function brewReadings(deps: Store, viewer: Viewer, bid: string): Promise<[number, number, number | null][]> {
  const b = await ownBrew(deps, viewer, bid)
  const eq = b.equipmentId ? await q.equipmentOf(deps.db, b.equipmentId) : null
  const device = b.deviceId ?? eq?.deviceId ?? null
  const pitch = stepsOf(batchFrom(b) ?? {}).find(st => st.kind === 'pitch')?.index ?? null
  const rows = await q.readingsOf(deps.db, b, device, pitch, new Date())
  return rows.map(r => [unix(r.at), r.temp, r.target])
}

/** Ограничения пивоварни пользователя: сохранённые у устройства, которым управляет сайт; нет — по умолчанию. */
async function brewLimits(deps: Store, userId: string): Promise<Limits> {
  const device = await controlledDevice(deps, userId)
  const stored = storedLimitsSchema.safeParse(device ? await q.deviceLimits(deps.db, device) : null)
  return stored.success ? { ...DEFAULT_LIMITS, ...stored.data } : DEFAULT_LIMITS
}

/** «Сварить»: новая партия по рецепту, который виден, на указанном своём или основном оборудовании — только на
 *  варочной системе. Рецепт партии — под его объём и эффективность (без оборудования — как есть), на пивоварне — с
 *  мощностью ТЭНа watts на шагах и heatWatts на нагреве. День и оборудование задаются один раз: рецепт партии
 *  посчитан под них, ошиблись — удалить и сварить заново. Без startedAt — варочный день идёт, с ним — уже сварено. */
export async function createBrew(deps: Store, viewer: Viewer, input: BrewIn): Promise<BrewDetail> {
  const at = checked(() => checkAt(input.startedAt, nowUnix()))
  const recipe = await recipeForBrew(deps, viewer, input.recipeId)
  const e = input.equipmentId ? await ownEquipment(deps, viewer, input.equipmentId) : await mainEquipment(deps, viewer.id)
  if (e && !isSystem(e.kind)) throw new Invalid('варят на варочной системе — кастрюле, котле или пивоварне')
  const limits = await brewLimits(deps, viewer.id)
  const batch = checked(() => batchRecipe(recipe.doc, e, input.watts, input.heatWatts, limits.maxSteps))
  const past = input.startedAt != null
  const id = await q.createBrew(deps.db, {
    userId: viewer.id, source: MANUAL, recipeId: recipe.id, name: recipe.name, equipmentId: e?.id ?? null,
    program: null, batchRecipe: dropNulls(batch) as Record<string, unknown>, plan: planOf(batch) as Record<string, unknown> | null,
    status: past ? 'finished' : 'running', startedAt: fromUnix(at), dayEndedAt: past ? fromUnix(at) : null,
  })
  return getBrew(deps, viewer, id)
}

/** Закончить варочный день — дальше брожение. Пока идёт программа пивоварни, день ведёт она (409). */
export async function finishBrew(deps: Store, viewer: Viewer, bid: string): Promise<BrewDetail> {
  const b = await ownBrew(deps, viewer, bid)
  if (b.source !== MANUAL && b.status === 'running') throw new Conflict('программа пивоварни ещё идёт — закончить день можно после неё')
  if (b.dayEndedAt === null) await q.endBrewDay(deps.db, b.id, patchOf(endDay(dayStateOf(b), nowUnix()))!)
  return getBrew(deps, viewer, b.id)
}

/** Удалить партию с журналом, температурой и событиями; идущую на пивоварне — нельзя (409). */
export async function deleteBrew(deps: Store, viewer: Viewer, bid: string) {
  const b = await ownBrew(deps, viewer, bid)
  if (b.status === 'running' && b.source !== MANUAL) throw new Conflict('варка на пивоварне ещё идёт — удалить можно после её конца')
  await q.deleteBrew(deps.db, b.id)
}

// ── записи ────────────────────────────────────────────────────────────────────

/** Запись в журнал: замер, веха, заметка или переход (у перехода без текста — название этапа или шага). Дрожжи
 *  заданы или вылито — варочный день позади. Не больше ENTRIES_MAX записей (409). */
export async function addEntry(deps: Store, viewer: Viewer, bid: string, input: EntryIn): Promise<EntryOut> {
  const { value, text } = checked(() => checkEntry(input.kind, input.value, input.text))
  const when = checked(() => checkAt(input.at, nowUnix(), 'время записи'))
  const b = await ownBrew(deps, viewer, bid)
  let label = text
  if (input.kind === 'stage') label ??= checked(() => stageName(planFrom(b), value!))
  if (input.kind === 'step') label ??= checked(() => stepName(stepsOf(batchFrom(b) ?? {}), value!))
  if (input.kind === 'dumped' && b.source !== MANUAL && b.status === 'running') {
    throw new Conflict('программа пивоварни ещё идёт — отметить можно после её конца')
  }
  const row = await q.addEntry(deps.db, b.id, { kind: input.kind, value, text: label, at: fromUnix(when) }, ENTRIES_MAX,
    brew => patchOf(afterEntryAdded(dayStateOf(brew), input.kind, when)))
  if (row === 'gone') throw new NotFound(NOT_FOUND)
  if (row === 'full') throw new Conflict(`в журнале варки уже ${ENTRIES_MAX} записей`)
  // шаг 5Б: запись step — сразу проверить таймеры этой партии (закладка «в начале» и прочее, чему пора сразу;
  // Python: brewday.tick(None, bid) в router.py)
  return entryView(row)
}

/** Правка записи: вид не меняется, у перехода — и номер; время не прислали — прежнее. Запись закончила варочный
 *  день — его конец переезжает вместе с ней. Значение и текст — как прислали (не прислали — пусто, как у сервиса). */
export async function editEntry(deps: Store, viewer: Viewer, bid: string, eid: string, input: EntryEdit): Promise<EntryOut> {
  const b = await ownBrew(deps, viewer, bid)
  const id = parseId(eid)
  const e = id ? await q.entryById(deps.db, b.id, id) : null
  if (!e) throw new NotFound('запись не найдена')
  const { value, text } = checked(() => checkEntry(e.kind, isTransition(e.kind) ? e.value : input.value, input.text))
  const when = input.at != null ? checked(() => checkAt(input.at, nowUnix(), 'время записи')) : null
  const row = await q.editEntry(deps.db, b.id, e.id, { value, text, ...(when !== null ? { at: fromUnix(when) } : {}) },
    (brew, entry) => (when === null ? null : patchOf(afterEntryMoved(dayStateOf(brew), entry.kind, unix(entry.at), when))))
  if (!row) throw new NotFound('запись не найдена')
  return entryView(row)
}

/** Удалить запись. Она закончила варочный день («дрожжи заданы», «вылито») и другой такой нет — день снова идёт. */
export async function removeEntry(deps: Store, viewer: Viewer, bid: string, eid: string) {
  const b = await ownBrew(deps, viewer, bid)
  const id = parseId(eid)
  const e = id ? await q.entryById(deps.db, b.id, id) : null
  if (!e) throw new NotFound('запись не найдена')
  await q.removeEntry(deps.db, b.id, e.id, DAY_ENDS,
    (brew, entry, others) => patchOf(afterEntryRemoved(dayStateOf(brew), entry.kind, unix(entry.at), others)))
}

// ── для пивоварни (шаг 6) ─────────────────────────────────────────────────────

/** Рецепт партии для загрузки программы в пивоварню (POST /brews/{bid}/upload): id рецепта и рецепт партии.
 *  Варочный день позади — 409, рецепта партии нет — 400 (logbook.snapshot и upload_brew в Python). */
export async function batchForUpload(deps: Store, viewer: Viewer, bid: string) {
  const b = await ownBrew(deps, viewer, bid)
  if (b.dayEndedAt !== null) throw new Conflict('варочный день этой партии позади')
  const recipe = batchFrom(b)
  if (!recipe) throw new Invalid('у этой варки нет рецепта партии')
  return { brewId: b.id, recipeId: b.recipeId, recipe }
}
