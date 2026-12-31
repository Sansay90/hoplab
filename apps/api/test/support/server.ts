// Настоящий сервис на порту для сквозных тестов хаба (как Service в service/tests/support.py): buildApp + listen,
// база — тестовая. restart() — новое приложение с чистой памятью на том же порту (база остаётся).
import type { AddressInfo } from 'node:net'
import { buildApp } from '../../src/app'
import { deviceBrews } from '../../src/brews'
import { createHub } from '../../src/brewery'
import type { Hub, HubOptions } from '../../src/brewery'
import { loadConfig } from '../../src/config'
import { createDb } from '../../src/db'
import { createEventBus } from '../../src/events'
import { createImageGate } from '../../src/photos'
import { createAuthLimits } from '../../src/throttle'
import { createOutbox, createPushOutbox, createTestJobs } from '../helpers'

type App = Awaited<ReturnType<typeof buildApp>>

/** Быстрые сроки хаба для тестов: hello ждём 0,5 с вместо 10, пачка показаний — раз в 50 мс. */
const FAST: Omit<HubOptions, 'db'> = { helloTimeoutMs: 500, readingFlushMs: 50, closeTimeoutMs: 2000 }

export class TestServer {
  port = 0
  app?: App
  /** Push не уходит наружу, а копится здесь (переживает restart): кому и что. */
  readonly push = createPushOutbox()

  constructor(readonly databaseUrl: string, readonly hubOptions: Omit<HubOptions, 'db'> = {}) {}

  async start() {
    const db = createDb(this.databaseUrl)
    const hub = createHub({ db, brews: deviceBrews, ...FAST, ...this.hubOptions })
    let app: App
    try {
      // журнал — по HUB_TEST_LOG=1, когда разбираешь падение
      app = await buildApp({ config: loadConfig({}), db, hub, mailer: createOutbox().mailer, limits: createAuthLimits(),
        jobs: createTestJobs().jobs,
        events: createEventBus(), pusher: this.push.pusher, images: createImageGate() }, { logger: process.env.HUB_TEST_LOG ? { level: 'debug' } : false })
    } catch (e) {
      await db.$client.end()                       // приложения нет — пул закрываем сами
      throw e
    }
    try {
      await app.listen({ host: '127.0.0.1', port: this.port })
    } catch (e) {
      await app.close()                            // закроет и пул
      throw e
    }
    this.port = (app.server.address() as AddressInfo).port
    this.app = app
    return this
  }

  get hub(): Hub {
    if (!this.app) throw new Error('сервис не запущен')
    return this.app.deps.hub
  }

  get agentUrl() {
    return `ws://127.0.0.1:${this.port}/api/agent`
  }

  async stop() {
    const app = this.app
    this.app = undefined
    await app?.close()
  }

  async restart() {
    await this.stop()
    return this.start()
  }
}
