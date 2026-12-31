// Команды пивоварне от сервиса (как Brewery.run в service/app/brewery/control.py): маршруты управления зовут
// runCommand и отдают { ok: true } или ошибку. Пивоварню пользователя находит devices.currentDevice.
import { AppError } from '../errors'
import type { Hub } from './hub'
import type { CommandArgs, CommandName } from './protocol'

/** Агент сам ждёт пивоварню до 30 с — дольше значит, что агент пропал. */
const COMMAND_TIMEOUT_MS = 35_000

export interface RunOptions {
  /** Текст ошибки, если агент ответил 404 (нет такой закладки и т. п.). */
  notFound?: string
  timeoutMs?: number
}

/** Команда через агента: Offline (503) — агента нет на связи, Lost (503) — связь оборвалась до ответа, 504 — не ответила,
 *  иначе — статус и текст из ответа агента (400 неверные данные, 404 нет такого, 502 пивоварня не подтвердила). */
export async function runCommand<N extends CommandName>(
  hub: Pick<Hub, 'command'>, deviceId: string | null | undefined, name: N, args: CommandArgs<N>,
  options: RunOptions = {},
): Promise<{ ok: true }> {
  let result
  try {
    result = await hub.command(deviceId, name, args, AbortSignal.timeout(options.timeoutMs ?? COMMAND_TIMEOUT_MS))
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') throw new AppError('пивоварня не ответила', 504)
    throw e
  }
  if (!result.ok) {
    const status = result.status || 502
    throw new AppError((status === 404 && options.notFound) || result.error || 'пивоварня не подтвердила команду', status)
  }
  return { ok: true }
}
