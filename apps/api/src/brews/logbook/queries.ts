// SQL журнала варок: партии пользователя, их записи, события и температура. Прав и HTTP здесь нет.
//
// Переходы партии (удаление, конец дня, запись в журнал и конец или возврат дня) — одна транзакция с замком на строку
// партии (select … for update): проверка состояния и запись идут под тем же замком, что и записи журнала пивоварни
// (хаб берёт строку партии тем же for update/for share), — запущенную тем временем программу не удалить и не
// перезаписать. Что поменять, решает сервис — функцией-решением без ввода-вывода, по прочитанной под замком строке.
// Порядок замков у всех — строка партии; несколько партий — по возрастанию id. Список и страница партии читаются
// одним снимком (repeatable read): фаза и итог — из одного состояния.
import { and, asc, count, desc, eq, exists, gte, inArray, isNull, lte, min, ne, not, or, sql } from 'drizzle-orm'
import { brewEntries, brews, events, readings } from '../../db/schema'
import type { Db, Tx } from '../../db'

export type BrewRow = typeof brews.$inferSelect
export type EntryRow = typeof brewEntries.$inferSelect
export type NewBrew = typeof brews.$inferInsert
/** Что журнал меняет у партии: конец варочного дня и исход. */
export type BrewPatch = Partial<Pick<BrewRow, 'dayEndedAt' | 'status' | 'endedAt'>>
export type Phase = 'brewday' | 'fermenting' | 'packaged' | 'dumped'
/** Решение под замком: изменить партию, ничего не менять (null) или отказать ('refused'). */
export type Decision = BrewPatch | null | 'refused'

/** Колонки партии для списка: без рецепта партии и программы — они большие, а итогу не нужны. */
const SUMMARY = {
  id: brews.id, userId: brews.userId, name: brews.name, status: brews.status, source: brews.source, recipeId: brews.recipeId,
  equipmentId: brews.equipmentId, startedAt: brews.startedAt, endedAt: brews.endedAt, dayEndedAt: brews.dayEndedAt,
  energyWh: brews.energyWh, plan: brews.plan,
}
export type BrewSummaryRow = Pick<BrewRow, keyof typeof SUMMARY>

/** Порядок записей — один для списка и страницы: по времени, затем по порядку записи и id (у перенесённых время может
 *  совпадать). */
const ENTRY_ORDER = [asc(brewEntries.at), asc(brewEntries.createdAt), asc(brewEntries.id)]

/** Чтение одним снимком: всё, что внутри, видит одно состояние базы. */
const snapshot = <T>(db: Db, fn: (tx: Tx) => Promise<T>) =>
  db.transaction(fn, { isolationLevel: 'repeatable read', accessMode: 'read only' })

const hasEntry = (db: Tx, kinds: string[]) => exists(db.select({ one: sql`1` }).from(brewEntries)
  .where(and(eq(brewEntries.brewId, brews.id), inArray(brewEntries.kind, kinds))))

/** Условие фазы — то же правило, что brewPhase в core: вылито важнее «разлито», дальше — идёт ли варочный день
 *  (соответствие закреплено тестом «фаза в списке — то же правило, что на странице»). */
function phaseWhere(db: Tx, phase: Phase) {
  if (phase === 'dumped') return hasEntry(db, ['dumped'])
  if (phase === 'packaged') return and(not(hasEntry(db, ['dumped'])), hasEntry(db, ['package']))
  const day = phase === 'brewday' ? isNull(brews.dayEndedAt) : sql`${brews.dayEndedAt} is not null`
  return and(not(hasEntry(db, ['dumped', 'package'])), day)
}

/** Партии пользователя, новые первыми (recipeId — только по нему, phase — только в этой фазе), сколько у каждой
 *  записей и её записи видов kinds — одним снимком. */
export function listBrews(db: Db, userId: string, options: { recipeId?: string | undefined; phase?: Phase | undefined; limit: number },
  kinds: readonly string[]) {
  return snapshot(db, async (tx) => {
    const where = [eq(brews.userId, userId)]
    if (options.recipeId) where.push(eq(brews.recipeId, options.recipeId))
    if (options.phase) where.push(phaseWhere(tx, options.phase)!)
    const rows = await tx.select(SUMMARY).from(brews).where(and(...where)).orderBy(desc(brews.startedAt), desc(brews.id)).limit(options.limit)
    const ids = rows.map(b => b.id)
    if (!ids.length) return { rows, counts: [], entries: [] }
    const counts = await tx.select({ id: brewEntries.brewId, n: count() }).from(brewEntries)
      .where(inArray(brewEntries.brewId, ids)).groupBy(brewEntries.brewId)
    const entries = await tx.select({ brewId: brewEntries.brewId, kind: brewEntries.kind, value: brewEntries.value, at: brewEntries.at })
      .from(brewEntries).where(and(inArray(brewEntries.brewId, ids), inArray(brewEntries.kind, [...kinds]))).orderBy(...ENTRY_ORDER)
    return { rows, counts, entries }
  })
}

export async function brewById(db: Db, id: string) {
  const [row] = await db.select().from(brews).where(eq(brews.id, id))
  return row ?? null
}

/** Партия, её записи и события пивоварни — одним снимком; партии нет — null. */
export function brewWithJournal(db: Db, id: string) {
  return snapshot(db, async (tx) => {
    const [brew] = await tx.select().from(brews).where(eq(brews.id, id))
    if (!brew) return null
    const entries = await tx.select().from(brewEntries).where(eq(brewEntries.brewId, id)).orderBy(...ENTRY_ORDER)
    const happened = await tx.select().from(events).where(eq(events.brewId, id)).orderBy(asc(events.at), asc(events.id))
    return { brew, entries, events: happened }
  })
}

export async function entryById(db: Db, brewId: string, id: string) {
  const [row] = await db.select().from(brewEntries).where(and(eq(brewEntries.id, id), eq(brewEntries.brewId, brewId)))
  return row ?? null
}

/** Температура партии по времени: её показания, а пока сусло в котле — и показания её пивоварни device вне программы
 *  (без партии) от начала варки до until: до первой задачи дрожжей или перехода к шагу pitchStep, до конца варочного
 *  дня; ни того, ни другого — до now. */
export async function readingsOf(db: Db, b: Pick<BrewRow, 'id' | 'startedAt' | 'dayEndedAt'>, device: string | null,
  pitchStep: number | null, now: Date) {
  let mine = eq(readings.brewId, b.id)
  if (device) {
    const moved = pitchStep == null
      ? eq(brewEntries.kind, 'pitch')
      : or(eq(brewEntries.kind, 'pitch'), and(eq(brewEntries.kind, 'step'), eq(brewEntries.value, pitchStep)))
    const [first] = await db.select({ at: min(brewEntries.at) }).from(brewEntries).where(and(eq(brewEntries.brewId, b.id), moved))
    const ends = [b.dayEndedAt, first?.at ?? null].filter(t => t !== null)
    const until = ends.length ? new Date(Math.min(...ends.map(t => t.getTime()))) : now
    mine = or(mine, and(isNull(readings.brewId), eq(readings.deviceId, device), gte(readings.at, b.startedAt), lte(readings.at, until)))!
  }
  return db.select({ at: readings.at, temp: readings.temp, target: readings.target }).from(readings).where(mine)
    .orderBy(asc(readings.at), asc(readings.id))
}

export async function createBrew(db: Db, values: NewBrew) {
  const [row] = await db.insert(brews).values(values).returning({ id: brews.id })
  return row!.id
}

/** Партия под замком до конца транзакции; нет — null. */
async function lockBrew(tx: Tx, id: string) {
  const [row] = await tx.select().from(brews).where(eq(brews.id, id)).for('update')
  return row ?? null
}

/** Изменить партию по решению decide(партия под замком). Нет партии — 'gone'. */
export async function changeBrew(db: Db, id: string, decide: (brew: BrewRow) => Decision) {
  return db.transaction(async (tx) => {
    const brew = await lockBrew(tx, id)
    if (!brew) return 'gone' as const
    const change = decide(brew)
    if (change === 'refused') return change
    if (change) await tx.update(brews).set(change).where(eq(brews.id, id))
    return 'ok' as const
  })
}

/** Удалить партию (с журналом, показаниями и событиями — каскадом), если allowed(партия под замком). */
export async function deleteBrew(db: Db, id: string, allowed: (brew: BrewRow) => boolean) {
  return db.transaction(async (tx) => {
    const brew = await lockBrew(tx, id)
    if (!brew) return 'gone' as const
    if (!allowed(brew)) return 'refused' as const
    await tx.delete(brews).where(eq(brews.id, id))
    return 'ok' as const
  })
}

/** Новая запись: не больше max на партию (иначе 'full'); decide(партия под замком) — что поменять у партии или
 *  отказ ('refused'). Партию удалили — 'gone'. */
export async function addEntry(db: Db, brewId: string, values: Pick<EntryRow, 'kind' | 'value' | 'text' | 'at'>, max: number,
  decide: (brew: BrewRow) => Decision) {
  return db.transaction(async (tx) => {
    const brew = await lockBrew(tx, brewId)
    if (!brew) return 'gone' as const
    const [mine] = await tx.select({ n: count() }).from(brewEntries).where(eq(brewEntries.brewId, brewId))
    if ((mine?.n ?? 0) >= max) return 'full' as const
    const change = decide(brew)
    if (change === 'refused') return change
    if (change) await tx.update(brews).set(change).where(eq(brews.id, brewId))
    const [row] = await tx.insert(brewEntries).values({ ...values, brewId }).returning()
    return row!
  })
}

/** Правка записи; patch(партия, запись до правки) — что поменять у партии. Запись пропала — null. */
export async function editEntry(db: Db, brewId: string, id: string, values: Partial<Pick<EntryRow, 'value' | 'text' | 'at'>>,
  patch: (brew: BrewRow, entry: EntryRow) => BrewPatch | null) {
  return db.transaction(async (tx) => {
    const brew = await lockBrew(tx, brewId)
    const [entry] = await tx.select().from(brewEntries).where(and(eq(brewEntries.id, id), eq(brewEntries.brewId, brewId)))
    if (!brew || !entry) return null
    const change = patch(brew, entry)
    if (change) await tx.update(brews).set(change).where(eq(brews.id, brewId))
    const [row] = await tx.update(brewEntries).set(values).where(eq(brewEntries.id, id)).returning()
    return row ?? null
  })
}

/** Удалить запись; patch(партия, запись, время остальных записей видов dayEnds) — что поменять у партии. */
export async function removeEntry(db: Db, brewId: string, id: string, dayEnds: readonly string[],
  patch: (brew: BrewRow, entry: EntryRow, others: Date[]) => BrewPatch | null) {
  await db.transaction(async (tx) => {
    const brew = await lockBrew(tx, brewId)
    const [entry] = await tx.select().from(brewEntries).where(and(eq(brewEntries.id, id), eq(brewEntries.brewId, brewId)))
    if (!brew || !entry) return
    const others = await tx.select({ at: brewEntries.at }).from(brewEntries)
      .where(and(eq(brewEntries.brewId, brewId), inArray(brewEntries.kind, [...dayEnds]), ne(brewEntries.id, id)))
    const change = patch(brew, entry, others.map(o => o.at))
    if (change) await tx.update(brews).set(change).where(eq(brews.id, brewId))
    await tx.delete(brewEntries).where(eq(brewEntries.id, id))
  })
}
