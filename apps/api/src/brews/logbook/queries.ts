// SQL журнала варок: партии пользователя, их записи, события и температура, ограничения пивоварни для «Сварить».
// Прав и HTTP здесь нет. Запись в журнал меняет и партию (конец или возврат варочного дня) — это одна транзакция с
// замком на строку партии; что поменять у партии, решает сервис (функция-решение без ввода-вывода).
import { and, asc, count, desc, eq, exists, gte, inArray, isNull, lte, min, ne, not, or, sql } from 'drizzle-orm'
import { brewEntries, brews, devices, equipment, events, readings } from '../../db/schema'
import type { Db, Tx } from '../../db'

export type BrewRow = typeof brews.$inferSelect
export type EntryRow = typeof brewEntries.$inferSelect
export type NewBrew = typeof brews.$inferInsert
/** Что журнал меняет у партии: конец варочного дня и исход. */
export type BrewPatch = Partial<Pick<BrewRow, 'dayEndedAt' | 'status' | 'endedAt'>>
export type Phase = 'brewday' | 'fermenting' | 'packaged' | 'dumped'

/** Колонки партии для списка: без рецепта партии и программы — они большие, а итогу не нужны. */
const SUMMARY = {
  id: brews.id, userId: brews.userId, name: brews.name, status: brews.status, source: brews.source, recipeId: brews.recipeId,
  equipmentId: brews.equipmentId, startedAt: brews.startedAt, endedAt: brews.endedAt, dayEndedAt: brews.dayEndedAt,
  energyWh: brews.energyWh, plan: brews.plan,
}
export type BrewSummaryRow = Pick<BrewRow, keyof typeof SUMMARY>

const hasEntry = (db: Db, kinds: string[]) => exists(db.select({ one: sql`1` }).from(brewEntries)
  .where(and(eq(brewEntries.brewId, brews.id), inArray(brewEntries.kind, kinds))))

/** Условие фазы — то же правило, что brewPhase в core: вылито важнее «разлито», дальше — идёт ли варочный день. */
function phaseWhere(db: Db, phase: Phase) {
  if (phase === 'dumped') return hasEntry(db, ['dumped'])
  if (phase === 'packaged') return and(not(hasEntry(db, ['dumped'])), hasEntry(db, ['package']))
  const day = phase === 'brewday' ? isNull(brews.dayEndedAt) : sql`${brews.dayEndedAt} is not null`
  return and(not(hasEntry(db, ['dumped', 'package'])), day)
}

/** Партии пользователя, новые первыми; recipeId — только по нему, phase — только в этой фазе. */
export async function listBrews(db: Db, userId: string, options: { recipeId?: string | undefined; phase?: Phase | undefined; limit: number }) {
  const where = [eq(brews.userId, userId)]
  if (options.recipeId) where.push(eq(brews.recipeId, options.recipeId))
  if (options.phase) where.push(phaseWhere(db, options.phase)!)
  return db.select(SUMMARY).from(brews).where(and(...where)).orderBy(desc(brews.startedAt), desc(brews.id)).limit(options.limit)
}

/** {id партии: сколько записей}. */
export async function entryCounts(db: Db, ids: string[]) {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const rows = await db.select({ id: brewEntries.brewId, n: count() }).from(brewEntries)
    .where(inArray(brewEntries.brewId, ids)).groupBy(brewEntries.brewId)
  for (const row of rows) out.set(row.id, row.n)
  return out
}

/** Записи видов kinds у партий ids — по времени: из них итог в списке. */
export async function entriesOfKinds(db: Db, ids: string[], kinds: readonly string[]) {
  if (!ids.length) return []
  return db.select({ brewId: brewEntries.brewId, kind: brewEntries.kind, value: brewEntries.value, at: brewEntries.at })
    .from(brewEntries).where(and(inArray(brewEntries.brewId, ids), inArray(brewEntries.kind, [...kinds])))
    .orderBy(asc(brewEntries.at), asc(brewEntries.createdAt))
}

/** {id оборудования: название}. */
export async function equipmentNames(db: Db, ids: string[]) {
  const out = new Map<string, string>()
  if (!ids.length) return out
  for (const row of await db.select({ id: equipment.id, name: equipment.name }).from(equipment).where(inArray(equipment.id, ids))) {
    out.set(row.id, row.name)
  }
  return out
}

export async function equipmentOf(db: Db, id: string) {
  const [row] = await db.select({ name: equipment.name, deviceId: equipment.deviceId }).from(equipment).where(eq(equipment.id, id))
  return row ?? null
}

export async function brewById(db: Db, id: string) {
  const [row] = await db.select().from(brews).where(eq(brews.id, id))
  return row ?? null
}

/** Записи партии по времени (равное время — по порядку записи). */
export async function entriesOf(db: Db, brewId: string) {
  return db.select().from(brewEntries).where(eq(brewEntries.brewId, brewId))
    .orderBy(asc(brewEntries.at), asc(brewEntries.createdAt), asc(brewEntries.id))
}

/** События пивоварни этой партии по времени. */
export async function eventsOf(db: Db, brewId: string) {
  return db.select().from(events).where(eq(events.brewId, brewId)).orderBy(asc(events.at), asc(events.id))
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

/** Ограничения пивоварни device, как их сохранил агент; нет — null. */
export async function deviceLimits(db: Db, device: string) {
  const [row] = await db.select({ limits: devices.limits }).from(devices).where(eq(devices.id, device))
  return row?.limits ?? null
}

export async function createBrew(db: Db, values: NewBrew) {
  const [row] = await db.insert(brews).values(values).returning({ id: brews.id })
  return row!.id
}

/** Варочный день позади: только если он ещё шёл (соседняя вкладка могла успеть раньше). */
export async function endBrewDay(db: Db, id: string, patch: BrewPatch) {
  await db.update(brews).set(patch).where(and(eq(brews.id, id), isNull(brews.dayEndedAt)))
}

export async function deleteBrew(db: Db, id: string) {
  await db.delete(brews).where(eq(brews.id, id))
}

/** Партия под замком до конца транзакции; нет — null. */
async function lockBrew(tx: Tx, id: string) {
  const [row] = await tx.select().from(brews).where(eq(brews.id, id)).for('update')
  return row ?? null
}

/** Новая запись: не больше max на партию (иначе 'full'); patch(партия) — что поменять у партии. Партию удалили —
 *  'gone'. */
export async function addEntry(db: Db, brewId: string, values: Pick<EntryRow, 'kind' | 'value' | 'text' | 'at'>, max: number,
  patch: (brew: BrewRow) => BrewPatch | null) {
  return db.transaction(async (tx) => {
    const brew = await lockBrew(tx, brewId)
    if (!brew) return 'gone' as const
    const [mine] = await tx.select({ n: count() }).from(brewEntries).where(eq(brewEntries.brewId, brewId))
    if ((mine?.n ?? 0) >= max) return 'full' as const
    const change = patch(brew)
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

/** Удалить запись; patch(партия, запись, сколько других записей видов dayEnds) — что поменять у партии. */
export async function removeEntry(db: Db, brewId: string, id: string, dayEnds: readonly string[],
  patch: (brew: BrewRow, entry: EntryRow, others: number) => BrewPatch | null) {
  await db.transaction(async (tx) => {
    const brew = await lockBrew(tx, brewId)
    const [entry] = await tx.select().from(brewEntries).where(and(eq(brewEntries.id, id), eq(brewEntries.brewId, brewId)))
    if (!brew || !entry) return
    const [others] = await tx.select({ n: count() }).from(brewEntries)
      .where(and(eq(brewEntries.brewId, brewId), inArray(brewEntries.kind, [...dayEnds]), ne(brewEntries.id, id)))
    const change = patch(brew, entry, others?.n ?? 0)
    if (change) await tx.update(brews).set(change).where(eq(brews.id, brewId))
    await tx.delete(brewEntries).where(eq(brewEntries.id, id))
  })
}
