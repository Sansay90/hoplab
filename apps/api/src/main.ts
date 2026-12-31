// Запуск: настройки → база и миграции → buildApp → listen → фоновые задачи; SIGTERM/SIGINT (docker stop) → app.close()
// (останавливает задачи, закрывает и базу).
import closeWithGrace from 'close-with-grace'
import { buildApp } from './app'
import { deviceBrews } from './brews'
import { createHub } from './brewery'
import { ConfigError, loadConfigFromProcess } from './config'
import { createDb, migrateDb } from './db'
import { createEventBus } from './events'
import { createMailer } from './mail'
import { createImageGate } from './photos'
import { createPusher } from './push'
import { createScheduler } from './scheduler'
import { createAuthLimits } from './throttle'

try {
  const config = loadConfigFromProcess()
  if (!config.databaseUrl) throw new ConfigError('Не задан DATABASE_URL (переменная окружения или файл .env)')
  // письма пишут в журнал приложения, которого к этому моменту ещё нет: журнал подставляется после сборки
  const logs: { current?: { info: (m: string) => void; warn: (m: string) => void; error: (m: string) => void } } = {}
  const mailer = createMailer(config.smtp, {
    warn: message => logs.current ? logs.current.warn(message) : console.warn(message),
    error: message => logs.current ? logs.current.error(message) : console.error(message),
  })
  const db = createDb(config.databaseUrl, { onError: error => console.error('база:', error.message) })
  const pusher = createPusher(db, config.vapid, {
    info: message => logs.current ? logs.current.info(message) : console.info(message),
    warn: message => logs.current ? logs.current.warn(message) : console.warn(message),
    error: message => logs.current ? logs.current.error(message) : console.error(message),
  })
  const events = createEventBus()
  const jobs = createScheduler({
    log: {
      info: message => logs.current ? logs.current.info(message) : console.info(message),
      error: (message, error) => {
        const text = error == null ? message : `${message}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`
        if (logs.current) logs.current.error(text)
        else console.error(text)
      },
    },
  })
  const deps = {
    config, db, mailer, limits: createAuthLimits(), events, pusher, images: createImageGate(), hub: createHub({ db, brews: deviceBrews }),
    jobs,
  }
  // не вышло поднять приложение — пул закрываем, иначе процесс не завершится
  const app = await migrateDb(db).then(() => buildApp(deps)).catch(async (e: unknown) => {
    await db.$client.end()
    throw e
  })

  logs.current = app.log
  // 10 с на всю остановку (docker stop_grace_period — 15 с): потоки SSE рвутся сразу, push досылается не дольше 4 с
  // (push/sender.ts, drainMs), остальное — HTTP-сервер и пул базы
  closeWithGrace({ delay: 10_000 }, async ({ signal, err }) => {
    if (err) app.log.error(err)
    app.log.info({ signal }, 'остановка')
    await app.close()
  })

  await app.listen({ host: config.host, port: config.port })
  // фоновые задачи — когда сервис принимает запросы: каждая проходит сразу (что пропущено, пока он стоял), дальше — по срокам
  jobs.start()
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(e.message)
  } else {
    console.error(e)
  }
  process.exit(1)
}
