// Новый ключ Web Push: pnpm --filter @hoplab/api vapid (dev) или node dist/cli/vapid.mjs (в образе) — печатает строку
// для .env, как `python -m app vapid`. Команде нужен один файл раздела, а не весь сервис.
import { newPrivateKey } from '../push/sender'

console.log(`VAPID_PRIVATE_KEY=${newPrivateKey()}`)
