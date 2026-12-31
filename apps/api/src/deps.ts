// Зависимости приложения: buildApp(deps) кладёт их в app.deps. Маршрут берёт app.deps и передаёт сервису нужную
// часть (Pick<Deps, 'db' | 'mailer'>); глобальных синглтонов нет, тесты подменяют зависимости целиком.
import type { Hub } from './brewery'
import type { Config } from './config'
import type { Db } from './db'
import type { Mailer } from './mail'
import type { AuthLimits } from './throttle'

export interface Deps {
  config: Config
  /** База: пул pg и Drizzle; закрывается вместе с приложением (app.close()). */
  db: Db
  /** Письма со ссылками; в тестах — ящик. */
  mailer: Mailer
  /** Лимиты попыток входа, писем и комментариев: счёт в памяти процесса, создаёт main.ts. */
  limits: AuthLimits
  /** Хаб агентов пивоварен (brewery/hub.ts): соединения, состояние, запись журнала, команды; app.close() его
   *  останавливает раньше, чем закрывается база. */
  hub: Hub
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: Deps
  }
}
