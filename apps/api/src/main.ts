// Запуск: настройки → база и миграции → buildApp → listen; SIGTERM/SIGINT (docker stop) → app.close() (закрывает и базу).
import closeWithGrace from 'close-with-grace'
import { buildApp } from './app'
import { deviceBrews } from './brews'
import { createHub } from './brewery'
import { ConfigError, loadConfigFromProcess } from './config'
import { createDb, migrateDb } from './db'
import { createMailer } from './mail'
import { createAuthLimits } from './throttle'

try {
  const config = loadConfigFromProcess()
  if (!config.databaseUrl) throw new ConfigError('Не задан DATABASE_URL (переменная окружения или файл .env)')
  // письма пишут в журнал приложения, которого к этому моменту ещё нет: журнал подставляется после сборки
  const logs: { current?: { warn: (m: string) => void; error: (m: string) => void } } = {}
  const mailer = createMailer(config.smtp, {
    warn: message => logs.current ? logs.current.warn(message) : console.warn(message),
    error: message => logs.current ? logs.current.error(message) : console.error(message),
  })
  const db = createDb(config.databaseUrl, { onError: error => console.error('база:', error.message) })
  // не вышло поднять приложение — пул закрываем, иначе процесс не завершится
  const app = await migrateDb(db).then(() => buildApp({ config, db, mailer, limits: createAuthLimits(), hub: createHub({ db, brews: deviceBrews }) })).catch(async (e: unknown) => {
    await db.$client.end()
    throw e
  })

  logs.current = app.log
  closeWithGrace({ delay: 10_000 }, async ({ signal, err }) => {
    if (err) app.log.error(err)
    app.log.info({ signal }, 'остановка')
    await app.close()
  })

  await app.listen({ host: config.host, port: config.port })
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(e.message)
  } else {
    console.error(e)
  }
  process.exit(1)
}
