// Зависимости приложения: buildApp(deps) кладёт их в app.deps. Маршрут берёт app.deps и передаёт сервису нужную
// часть (Pick<Deps, 'db' | 'mailer'>); глобальных синглтонов нет, тесты подменяют зависимости целиком.
import type { Hub } from './brewery'
import type { Config } from './config'
import type { Db } from './db'
import type { EventBus } from './events'
import type { Mailer } from './mail'
import type { ImageGate } from './photos'
import type { Pusher } from './push'
import type { Jobs } from './scheduler'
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
  /** Шина событий для открытых вкладок (поток SSE); создаёт main.ts, закрывается вместе с приложением. */
  events: EventBus
  /** Web Push на устройства; без ключа VAPID выключен (enabled = false); в тестах — подмена со списком отправленного. */
  pusher: Pusher
  /** Очередь разбора картинок (фото рецептов и аватары): по одной за раз, память контейнера мала. */
  images: ImageGate
  /** Фоновые задачи (src/scheduler.ts): напоминания, таймеры варочного дня, чистки. Создаёт и запускает main.ts,
   *  задачи ставит buildApp; app.close() останавливает раньше, чем закрываются push и база. В тестах не запущен. */
  jobs: Jobs
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: Deps
  }
}
