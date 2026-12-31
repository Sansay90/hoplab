// SQL раздела: оборудование пользователя и мощность ТЭНа его последних партий. Прав и HTTP здесь нет.
// Правки основной системы идут под замком на строку пользователя (select … for update), а база держит то же
// частичным уникальным индексом ix_equipment_one_main.
import { SYSTEM_DEFAULTS, SYSTEMS } from '@hoplab/core'
import { and, asc, count, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import { brews, devices, equipment, users } from '../db/schema'
import type { DbOrTx, Tx } from '../db/client'

export type EquipmentRow = typeof equipment.$inferSelect
/** Что пишется в строку оборудования при создании и правке: название, заметки и параметры по виду. */
export type EquipmentValues = Pick<typeof equipment.$inferInsert, 'name' | 'notes' | 'volume' | 'efficiency' | 'evaporation' | 'kettle' | 'props'>

const EASYBREW = 'easybrew'

/** Замок на строку пользователя до конца транзакции: правки основной системы — по одной. */
async function lockUser(tx: DbOrTx, userId: string) {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update')
}

/** Основное первым, остальное — по порядку добавления. */
export async function listByUser(db: DbOrTx, userId: string) {
  return db.select().from(equipment).where(eq(equipment.userId, userId))
    .orderBy(desc(equipment.main), asc(equipment.createdAt), asc(equipment.id))
}

export async function byId(db: DbOrTx, id: string) {
  const [row] = await db.select().from(equipment).where(eq(equipment.id, id))
  return row ?? null
}

/** Оборудование по id (чьё — не проверяется: для подписей партий своего владельца). */
export async function byIds(db: DbOrTx, ids: string[]) {
  if (!ids.length) return []
  return db.select().from(equipment).where(inArray(equipment.id, ids))
}

/** Оборудование, которым стала пивоварня device; нет — null. */
export async function byDevice(db: DbOrTx, device: string) {
  const [row] = await db.select().from(equipment).where(eq(equipment.deviceId, device)).orderBy(asc(equipment.createdAt), asc(equipment.id)).limit(1)
  return row ?? null
}

/** Основная варочная система пользователя или null. */
export async function mainByUser(db: DbOrTx, userId: string) {
  const [row] = await db.select().from(equipment).where(and(eq(equipment.userId, userId), eq(equipment.main, true)))
  return row ?? null
}

/** Пивоварня, которой управляет сайт: пока у пользователя она одна — последняя заведённая; или null. */
export async function controlledDeviceId(db: DbOrTx, userId: string) {
  const [row] = await db.select({ id: devices.id }).from(devices).where(eq(devices.userId, userId))
    .orderBy(desc(devices.createdAt), desc(devices.id)).limit(1)
  return row?.id ?? null
}

// Мощность в рецепте партии — целое число: на любой паузе, кипячении или нагреве. null, не число и дробь не в счёт.
// Условие в SQL ровно то же, что разбирает сервис (service.ts, wattsOf): иначе партия без мощности вытеснила бы старую с ней.
const WATTS = '@.type() == "number" && @ == @.floor()'
const hasWatts = (doc: typeof brews.batchRecipe) => sql`(${sql.join(
  ['$.mash[*].watts', '$.boil.watts', '$.heat.watts']
    .map(path => sql`jsonb_path_exists(${doc}, ${sql.raw(`'${path} ? (${WATTS})'`)})`),
  sql` or `,
)})`

/** Рецепт партии (batchRecipe) последней варки на каждом из оборудования ids, где мощность ТЭНа задана числом
 *  (на любой паузе, кипячении или нагреве): партия без мощности — от агента, старой вкладки или с `heat: null` —
 *  не в счёт и более старую партию с ней не вытесняет. */
export async function lastBatchRecipes(db: DbOrTx, ids: string[]) {
  if (!ids.length) return []
  const doc = brews.batchRecipe
  return db.selectDistinctOn([brews.equipmentId], { equipmentId: brews.equipmentId, batchRecipe: doc }).from(brews)
    .where(and(inArray(brews.equipmentId, ids), isNotNull(doc), hasWatts(doc)))
    .orderBy(brews.equipmentId, desc(brews.startedAt))
}

/** Добавить оборудование; не больше max (иначе 'full'). Первая варочная система (system) — основная.
 *  Значения проверяются колбэком values уже под замком и после проверки лимита — как у Python: на полном списке
 *  отвечает «уже 100», а не «назовите оборудование»; ошибка колбэка откатывает транзакцию. */
export async function create(db: DbOrTx, userId: string, kind: string, values: () => EquipmentValues, system: boolean, max: number) {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId)
    const [mine] = await tx.select({ n: count() }).from(equipment).where(eq(equipment.userId, userId))
    if ((mine?.n ?? 0) >= max) return 'full' as const
    const checked = values()
    const main = system && await mainByUser(tx, userId) === null
    const [row] = await tx.insert(equipment).values({ ...checked, userId, kind, main }).returning()
    return row!
  })
}

/** Записать параметры (вид не меняется); оборудование пропало (удалили из соседней вкладки) — null. */
export async function update(db: DbOrTx, userId: string, id: string, values: EquipmentValues) {
  const [row] = await db.update(equipment).set(values).where(and(eq(equipment.id, id), eq(equipment.userId, userId))).returning()
  return row ?? null
}

/** Сделать основным: прежняя основная снимается раньше новой — основная в базе одна. null — оборудование пропало. */
export async function makeMain(db: DbOrTx, userId: string, id: string) {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId)
    const [target] = await tx.select().from(equipment).where(and(eq(equipment.id, id), eq(equipment.userId, userId)))
    if (!target) return null
    await tx.update(equipment).set({ main: false }).where(and(eq(equipment.userId, userId), eq(equipment.main, true), ne(equipment.id, id)))
    const [row] = await tx.update(equipment).set({ main: true }).where(eq(equipment.id, id)).returning()
    return row ?? null
  })
}

/** Удалить; основную удалили — основной становится самая ранняя из оставшихся систем. */
export async function remove(db: DbOrTx, userId: string, id: string) {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId)
    const [row] = await tx.select().from(equipment).where(and(eq(equipment.id, id), eq(equipment.userId, userId)))
    if (!row) return 'not_found' as const
    if (row.deviceId !== null) return 'connected' as const
    await tx.delete(equipment).where(eq(equipment.id, id))
    if (row.main) {
      const [next] = await tx.select({ id: equipment.id }).from(equipment)
        .where(and(eq(equipment.userId, userId), inArray(equipment.kind, SYSTEMS)))
        .orderBy(asc(equipment.createdAt), asc(equipment.id)).limit(1)
      if (next) await tx.update(equipment).set({ main: true }).where(eq(equipment.id, next.id))
    }
    return 'ok' as const
  })
}

/** Замок на строку владельца в общем порядке раздела — хаб берёт его в своей транзакции до вставки devices:
 *  вставка строки с внешним ключом на users уже держит общий замок этой строки, и две такие вставки подряд
 *  не смогли бы потом взять эксклюзивный. */
export function lockOwner(tx: Tx, userId: string) {
  return lockUser(tx, userId)
}

/** Пивоварня, которую агент завёл впервые, — оборудованием пивовара: заранее добавленное «Easy Brew» без пивоварни
 *  получает её, иначе заводится новое (со средними цифрами); основным — если основного ещё нет. Устройство уже
 *  вставлено (в той же транзакции, если db — она) и принадлежит владельцу; повторный вызов ничего не меняет. */
export async function attachDevice(db: DbOrTx, device: { id: string; userId: string; name: string | null }) {
  return db.transaction(async (tx) => {
    await lockUser(tx, device.userId)
    const [owned] = await tx.select({ id: devices.id }).from(devices)
      .where(and(eq(devices.id, device.id), eq(devices.userId, device.userId)))
    if (!owned) return 'foreign' as const
    const [already] = await tx.select().from(equipment).where(eq(equipment.deviceId, device.id))
    if (already) return already
    const [planned] = await tx.select().from(equipment)
      .where(and(eq(equipment.userId, device.userId), eq(equipment.kind, EASYBREW), sql`${equipment.deviceId} is null`))
      .orderBy(asc(equipment.createdAt), asc(equipment.id)).limit(1)
    if (planned) {
      const [row] = await tx.update(equipment).set({ deviceId: device.id }).where(eq(equipment.id, planned.id)).returning()
      return row!
    }
    const main = await mainByUser(tx, device.userId) === null
    const [row] = await tx.insert(equipment).values({
      userId: device.userId, name: device.name || 'Easy Brew', kind: EASYBREW, deviceId: device.id, main, ...SYSTEM_DEFAULTS,
    }).returning()
    return row!
  })
}
