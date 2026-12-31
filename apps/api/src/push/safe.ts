// Ошибки, которые попадают в журнал: без адреса подписки, ключей и текста SQL с параметрами. Сообщение исключения
// Drizzle включает запрос целиком вместе со значениями (endpoint, p256dh, auth), поэтому в журнал идёт только
// безопасное: имя и код (pg — SQLSTATE, сеть — ECONNRESET и т. п.), статус ответа push-сервиса.
const field = (value: unknown, name: string) =>
  typeof value === 'object' && value !== null && name in value ? (value as Record<string, unknown>)[name] : undefined

/** Короткое описание ошибки для журнала: «статус 500», «код 22021» или имя ошибки. */
export function describeError(e: unknown) {
  const status = field(e, 'statusCode')
  if (typeof status === 'number') return `статус ${status}`
  const code = field(e, 'code') ?? field(field(e, 'cause'), 'code')
  if (typeof code === 'string' || typeof code === 'number') return `код ${code}`
  return e instanceof Error ? e.name : 'неизвестная ошибка'
}

/** Сбой работы с подписками: сообщение — только операция, пользователь и код; исходное исключение не прикладывается. */
class SubscriptionStoreError extends Error {
  constructor(operation: string, userId: string, cause: unknown) {
    super(`подписки push: ${operation} (пользователь ${userId}): ${describeError(cause)}`)
    this.name = 'SubscriptionStoreError'
  }
}

/** Выполнить операцию с подписками; сбой — SubscriptionStoreError. */
export async function guarded<T>(operation: string, userId: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    throw new SubscriptionStoreError(operation, userId, e)
  }
}
