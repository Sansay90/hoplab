// OpenAPI-описание сервиса для типов интерфейса (nuxt-open-fetch): приложение собирается из заглушек зависимостей,
// без базы и сети — схема строится только по маршрутам. Выгружает его CLI `pnpm --filter @hoplab/api openapi`.
import { buildApp } from './app'
import { loadConfig } from './config'
import { createHub } from './brewery'
import { createDb } from './db'
import { createEventBus } from './events'
import { createImageGate } from './photos'
import { createScheduler } from './scheduler'
import { createAuthLimits } from './throttle'

/** Документ OpenAPI всех маршрутов; пул базы создаётся, но не подключается (pg открывает соединение по первому запросу). */
export async function buildOpenApi() {
  const db = createDb('postgresql://hoplab@127.0.0.1:1/none')
  const app = await buildApp({
    config: loadConfig({}),
    db,
    mailer: { send: () => undefined },
    limits: createAuthLimits(),
    events: createEventBus(),
    pusher: { enabled: false, publicKey: null, notify: () => false, close: () => Promise.resolve() },
    images: createImageGate(),
    hub: createHub({ db }),
    jobs: createScheduler({ log: { info: () => undefined, error: () => undefined } }),
  }, { logger: false })
  try {
    await app.ready()
    return app.swagger()
  } finally {
    await app.close()
  }
}

/** Текст файла: ключи в порядке построения, отступ 2, как у `python -m app openapi`; без экранирования кириллицы. */
export const openApiText = (spec: unknown) => `${JSON.stringify(spec, null, 2)}\n`
