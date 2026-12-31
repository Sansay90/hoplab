// Смысл журнала варок (спецификация — service/app/brewery/logbook.py): партии пивовара — с пивоварни и записанные
// вручную, в каждой — лента записей. Правила (проверка записей, фаза, конец и возврат варочного дня, план и рецепт
// партии, шаги дня) — в @hoplab/core: logbook.ts и daysteps.ts; здесь — права, ошибки и порядок.
//
// «Сварить» заводит партию по рецепту, который видно (свой или опубликованный): сегодня — варочный день идёт, задним
// числом — уже сварено. У партии — рецепт партии (рецепт под объём и эффективность оборудования на момент варки, с его
// испарением и мощностью ТЭНа для пивоварни: правка оригинала его не трогает) и план по нему. Варку видит и ведёт только
// её пивовар; чужая и мусорный id — NotFound. Запреты, зависящие от программы пивоварни (удалить, закончить день,
// «вылито»), проверяются по строке партии под замком — в той же транзакции, что и сам переход.
import {
  abvOf, afterEntryAdded, afterEntryMoved, afterEntryRemoved, batchRecipe, BrewError, brewPhase, checkAt,
  checkEntry, DAY_ENDS, deviceProgram, endDay, ENTRIES_MAX, fermentStart, isSystem, isTransition, MANUAL, planOf, progress, recipeSchema,
  stageName, stepName, stepsOf, SUMMARY_KINDS, summaryOf,
} from '@hoplab/core'
import type { BrewPlan, BrewTotals, DayPatch, DayState, Limits, Recipe } from '@hoplab/core'
import { canManageBrew } from '../../access'
import type { Viewer } from '../../auth'
import { eventView, limitsOf, runCommand } from '../../brewery'
import type { Deps } from '../../deps'
import { controlledDevice, equipmentOfUser, mainEquipment, ownEquipment } from '../../equipment'
import { Conflict, Invalid, NotFound } from '../../errors'
import { parseId } from '../../ids'
import { dropNulls, recipeForBrew } from '../../recipes'
import * as q from './queries'
import type { BrewPatch, BrewRow, BrewSummaryRow, EntryRow } from './queries'
import { deviceRecipeSchema } from '../../schemas'
import { brewPlanSchema } from './schemas'
import type { BrewDetail, BrewIn, BrewSummary, EntryEdit, EntryIn, EntryOut, ListQuery } from './schemas'

type Store = Pick<Deps, 'db'>

const NOT_FOUND = 'варка не найдена'
const RUNNING_DELETE = 'варка на пивоварне ещё идёт — удалить можно после её конца'
const RUNNING_FINISH = 'программа пивоварни ещё идёт — закончить день можно после неё'
const RUNNING_DUMP = 'программа пивоварни ещё идёт — отметить можно после её конца'
const UPLOADED_FINISHED = 'варочный день этой партии уже закончен — программа осталась в пивоварне, запускать её не нужно'
const UPLOADED_GONE = 'партию удалили — программа осталась в пивоварне, запускать её не нужно'
/** Сколько запрос записи шага ждёт проход таймеров партии (запись уже в базе): проход за чужим замком доделается сам. */
const STEP_TIMERS_WAIT_MS = 2000

const unix = (date: Date) => date.getTime() / 1000
const unixOrNull = (date: Date | null) => (date ? unix(date) : null)
const fromUnix = (seconds: number) => new Date(Math.round(seconds * 1000))
const nowUnix = () => Date.now() / 1000

/** Программа пивоварни этой партии идёт — день ведёт она. */
const programRunning = (b: Pick<BrewRow, 'source' | 'status'>) => b.source !== MANUAL && b.status === 'running'

/** Правило журнала не пустило — 400 с его текстом. */
function checked<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof BrewError) throw new Invalid(e.message)
    throw e
  }
}

/** План из базы — по схеме (у старых планов этапы без условия — по дням), все поля на месте (пустые — null, как у
 *  Python); не разобрался — плана нет. */
function planFrom(row: Pick<BrewRow, 'plan'>): BrewPlan | null {
  const parsed = brewPlanSchema.safeParse(row.plan)
  if (!row.plan || !parsed.success) return null
  const p = parsed.data
  return {
    og: p.og ?? null, fg: p.fg ?? null, abv: p.abv ?? null, volume: p.volume ?? null, efficiency: p.efficiency ?? null,
    fermentation: p.fermentation?.map(st => ({ ...st, name: st.name ?? null, gravity: st.gravity ?? null })) ?? null,
    dryHops: p.dryHops?.map(d => ({ ...d, day: d.day ?? null, gravity: d.gravity ?? null })) ?? null,
  }
}

/** Рецепт партии из базы — по схеме рецепта (недостающее — по умолчанию); не разобрался — нет рецепта партии. */
function batchFrom(row: Pick<BrewRow, 'batchRecipe'>): Recipe | null {
  const parsed = recipeSchema.safeParse(row.batchRecipe)
  return row.batchRecipe && parsed.success ? parsed.data : null
}

/** Программа, как она была в пивоварне (DeviceRecipe), с пустыми полями — null; не разобралась — нет. */
function programFrom(row: Pick<BrewRow, 'program'>): BrewDetail['recipe'] {
  const parsed = row.program ? deviceRecipeSchema.safeParse(row.program) : null
  if (!parsed?.success) return null
  const r = parsed.data
  return { name: r.name ?? null, id: r.id ?? null, brewId: r.brewId ?? null, steps: r.steps.map(s => ({ ...s, name: s.name ?? null })) }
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

/** Названия оборудования партий пользователя — функцией раздела оборудования. */
async function equipmentNames(deps: Store, userId: string, ids: (string | null)[]) {
  const rows = await equipmentOfUser(deps, userId, ids.filter(id => id !== null))
  return new Map(rows.map(e => [e.id, e]))
}

// ── партии ────────────────────────────────────────────────────────────────────

/** Свои партии, новые первыми; recipe — только по этому рецепту (мусорный id — пусто), phase — только в этой фазе.
 *  Выборка и итог по записям — одним снимком: фаза в ответе — та же, по которой отобрали. */
export async function listBrews(deps: Store, viewer: Viewer, query: ListQuery): Promise<BrewSummary[]> {
  let recipeId: string | undefined
  if (query.recipe) {
    const id = parseId(query.recipe)
    if (!id) return []
    recipeId = id
  }
  const { rows, counts, entries } = await q.listBrews(deps.db, viewer.id, { recipeId, phase: query.phase ?? undefined, limit: query.limit }, SUMMARY_KINDS)
  const names = await equipmentNames(deps, viewer.id, rows.map(b => b.equipmentId))
  const count = new Map(counts.map(c => [c.id, c.n]))
  const byBrew = new Map<string, { kind: string; value: number | null; at: number }[]>()
  for (const m of entries) byBrew.set(m.brewId, [...(byBrew.get(m.brewId) ?? []), { kind: m.kind, value: m.value, at: unix(m.at) }])
  return rows.map(b => summaryView(b, summaryOf(byBrew.get(b.id) ?? []), count.get(b.id) ?? 0,
    b.equipmentId ? names.get(b.equipmentId)?.name ?? null : null))
}

/** Партия: рецепт партии, план, шаги варочного дня и где она сейчас, записи журнала и события пивоварни — одним
 *  снимком. */
export async function getBrew(deps: Store, viewer: Viewer, bid: string): Promise<BrewDetail> {
  const id = parseId(bid)
  const found = id ? await q.brewWithJournal(deps.db, id) : null
  if (!found || !canManageBrew(viewer, found.brew)) throw new NotFound(NOT_FOUND)
  const { brew: b, entries, events } = found
  const names = await equipmentNames(deps, viewer.id, [b.equipmentId])
  const facts = entries.map(e => ({ kind: e.kind, value: e.value, at: unix(e.at) }))
  const snapshot = batchFrom(b)
  // температуру затора пишет пивоварня, когда программа этой партии шла в ней (тогда показания идут в партию), —
  // ручного замера нет; уже записанный замер остаётся на своём шаге
  const automated = (b.deviceId !== null || b.source !== MANUAL) && !entries.some(e => e.kind === 'mash_temp')
  const steps = snapshot ? stepsOf(snapshot, automated) : []
  const { current, starts } = progress(steps, unix(b.startedAt), facts,
    events.map(e => ({ at: unix(e.at), kind: e.kind, data: e.data })))
  return {
    ...summaryView(b, summaryOf(facts), entries.length, b.equipmentId ? names.get(b.equipmentId)?.name ?? null : null),
    recipe: programFrom(b),
    snapshot,
    plan: planFrom(b),
    brewDay: steps.map(st => ({ ...st, at: starts.get(st.index) ?? null })),   // own отбросит схема ответа
    currentStep: current,
    events: events.map(eventView),
    entries: entries.map(entryView),
  }
}

/** Температура партии с пивоварни: [unix-время, °C, цель °C] по времени. Пока сусло в котле — её и показания её
 *  пивоварни вне программы (после конца программы — охлаждение, до неё — нагрев рукой). Сусло ушло в ферментер —
 *  переход к «Задать дрожжи» или дрожжи заданы, конец дня — дальше котёл не её (в нём уже следующая вода). */
export async function brewReadings(deps: Store, viewer: Viewer, bid: string): Promise<[number, number, number | null][]> {
  const b = await ownBrew(deps, viewer, bid)
  const eq = (await equipmentNames(deps, viewer.id, [b.equipmentId])).get(b.equipmentId ?? '')
  const device = b.deviceId ?? eq?.deviceId ?? null
  // как у Python: без рецепта партии шаги — из пустого рецепта (подготовка, охлаждение, дрожжи)
  const pitch = stepsOf(batchFrom(b) ?? {}).find(st => st.kind === 'pitch')?.index ?? null
  const rows = await q.readingsOf(deps.db, b, device, pitch, new Date())
  return rows.map(r => [unix(r.at), r.temp, r.target])
}

/** Ограничения пивоварни пользователя: сохранённые у устройства, которым управляет сайт; нет — по умолчанию. */
async function brewLimits(deps: Store, userId: string): Promise<Limits> {
  return limitsOf(deps, await controlledDevice(deps, userId))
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

/** Отказ по решению под замком → ошибка предметной области. */
function outcome(result: 'gone' | 'refused' | 'ok', refused: string) {
  if (result === 'gone') throw new NotFound(NOT_FOUND)
  if (result === 'refused') throw new Conflict(refused)
}

/** Закончить варочный день — дальше брожение. Пока идёт программа пивоварни, день ведёт она (409). */
export async function finishBrew(deps: Store, viewer: Viewer, bid: string): Promise<BrewDetail> {
  const b = await ownBrew(deps, viewer, bid)
  outcome(await q.changeBrew(deps.db, b.id, (brew) => {
    if (programRunning(brew)) return 'refused'
    return brew.dayEndedAt === null ? patchOf(endDay(dayStateOf(brew), nowUnix())) : null
  }), RUNNING_FINISH)
  return getBrew(deps, viewer, b.id)
}

/** Удалить партию с журналом, температурой и событиями; идущую на пивоварне — нельзя (409). */
export async function deleteBrew(deps: Store, viewer: Viewer, bid: string) {
  const b = await ownBrew(deps, viewer, bid)
  outcome(await q.deleteBrew(deps.db, b.id, brew => !programRunning(brew)), RUNNING_DELETE)
}

// ── записи ────────────────────────────────────────────────────────────────────

/** Запись в журнал: замер, веха, заметка или переход (у перехода без текста — название этапа или шага). Дрожжи
 *  заданы или вылито — варочный день позади. Не больше ENTRIES_MAX записей (409). После перехода к шагу — проход
 *  таймеров этой партии (deps.jobs; ждём не дольше STEP_TIMERS_WAIT_MS, ошибка — в журнал планировщика, запись уже
 *  сделана). */
export async function addEntry(deps: Pick<Deps, 'db' | 'jobs'>, viewer: Viewer, bid: string, input: EntryIn): Promise<EntryOut> {
  const { value, text } = checked(() => checkEntry(input.kind, input.value, input.text))
  const when = checked(() => checkAt(input.at, nowUnix(), 'время записи'))
  const b = await ownBrew(deps, viewer, bid)
  let label = text
  if (input.kind === 'stage') label ??= checked(() => stageName(planFrom(b), value!))
  // без рецепта партии шагов нет (brewDay пустой) — как у Python, перехода к шагу тоже нет
  const snapshot = batchFrom(b)
  if (input.kind === 'step') label ??= checked(() => stepName(snapshot ? stepsOf(snapshot) : [], value!))
  const row = await q.addEntry(deps.db, b.id, { kind: input.kind, value, text: label, at: fromUnix(when) }, ENTRIES_MAX, (brew) => {
    if (input.kind === 'dumped' && programRunning(brew)) return 'refused'
    return patchOf(afterEntryAdded(dayStateOf(brew), input.kind, when))
  })
  if (row === 'gone') throw new NotFound(NOT_FOUND)
  if (row === 'full') throw new Conflict(`в журнале варки уже ${ENTRIES_MAX} записей`)
  if (row === 'refused') throw new Conflict(RUNNING_DUMP)
  // переход к шагу — таймеры этой партии сразу (закладка «в начале» и прочее, чему пора сразу), не дожидаясь прохода;
  // планировщик пересчитает и ближайший срок (Python: brewday.tick(None, bid) в router.py)
  if (input.kind === 'step') await deps.jobs.run('brewday', { scope: b.id, waitMs: STEP_TIMERS_WAIT_MS })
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

/** Удалить запись. Она закончила варочный день («дрожжи заданы», «вылито»): других таких нет — день снова идёт, есть —
 *  конец дня переезжает на самую раннюю из них. */
export async function removeEntry(deps: Store, viewer: Viewer, bid: string, eid: string) {
  const b = await ownBrew(deps, viewer, bid)
  const id = parseId(eid)
  const e = id ? await q.entryById(deps.db, b.id, id) : null
  if (!e) throw new NotFound('запись не найдена')
  await q.removeEntry(deps.db, b.id, e.id, DAY_ENDS,
    (brew, entry, others) => patchOf(afterEntryRemoved(dayStateOf(brew), entry.kind, unix(entry.at), others.map(unix))))
}

// ── для пивоварни (шаг 6) ─────────────────────────────────────────────────────

/** Рецепт партии для загрузки программы в пивоварню (POST /brews/{bid}/upload): id рецепта и рецепт партии.
 *  Варочный день позади — 409, рецепта партии нет — 400 (logbook.snapshot и upload_brew в Python). */
export async function batchForUpload(deps: Store, viewer: Viewer, bid: string) {
  const b = await ownBrew(deps, viewer, bid)
  if (b.dayEndedAt !== null) throw new Conflict('варочный день этой партии позади')
  const recipe = batchFrom(b)
  if (!recipe) throw new Invalid('у этой варки нет рецепта партии')
  return { brewId: b.id, recipeId: b.recipeId, equipmentId: b.equipmentId, recipe }
}

/** Партия, которую запускают со страницы партии (POST /recipe/start?brew=): своя — иначе 404, как несуществующая;
 *  варочный день позади — 409 (программа такой партии могла остаться в пивоварне после отказа загрузки) → id. */
export async function batchForStart(deps: Store, viewer: Viewer, bid: string) {
  const b = await ownBrew(deps, viewer, bid)
  if (b.dayEndedAt !== null) throw new Conflict('варочный день этой партии позади — запускать её программу не нужно')
  return b.id
}

/** Загрузить программу рецепта партии в свою пивоварню (POST /brews/{bid}/upload, upload_brew и Brewery.program у
 *  Python): программа несёт id партии — запущенная, она идёт варкой в эту партию. Шагу без мощности — потолок модели;
 *  пивоварня программу не примет — 400; варочный день позади — 409; агента нет на связи — 503. Партия посчитана под
 *  оборудование, которое привязано к другой пивоварне, чем та, которой сейчас управляет сайт, — 409: программа под одну
 *  пивоварню не уходит на другую. Пока команда шла, партию закончили или удалили — 409 (программа в пивоварне остаётся). */
export async function uploadBatch(deps: Pick<Deps, 'db' | 'hub'>, viewer: Viewer, bid: string) {
  const { brewId, recipeId, equipmentId, recipe } = await batchForUpload(deps, viewer, bid)
  const device = await controlledDevice(deps, viewer.id)
  const planned = equipmentId ? (await equipmentOfUser(deps, viewer.id, [equipmentId]))[0]?.deviceId ?? null : null
  if (planned && planned !== device) throw new Conflict('партия рассчитана на другую пивоварню — загрузить можно только в неё')
  const built = deviceProgram(recipeId ?? '', recipe, brewId, await limitsOf(deps, device))
  if ('error' in built) throw new Invalid(built.error)
  const done = await runCommand(deps.hub, device, 'upload', { program: { ...built.program } })
  // пока команда шла к агенту, партию могли закончить или удалить: перечитываем под замком строки партии (его же
  // берут «закончить день» и удаление). Программу из пивоварни не убираем — говорим, что запускать её не нужно
  const after = await q.changeBrew(deps.db, brewId, brew => (brew.dayEndedAt !== null ? 'refused' : null))
  if (after === 'gone') throw new Conflict(UPLOADED_GONE)
  if (after === 'refused') throw new Conflict(UPLOADED_FINISHED)
  return done
}
