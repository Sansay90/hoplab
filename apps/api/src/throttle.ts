// Лимиты попыток: от подбора пароля и спама письмами. Счёт — в памяти процесса: перезапуск его сбрасывает
// (service/app/auth/throttle.py). Состояние живёт в объекте, который создаёт main.ts и кладёт в deps.

const SWEEP_AT = 10_000
/** Больше ключей не держим: при наплыве с новых адресов вытесняются самые давние (память процесса ограничена). */
const MAX_KEYS = 4 * SWEEP_AT
const defaultNow = () => performance.now() / 1000

export interface Throttle {
  /** Сколько секунд ждать, если лимит исчерпан, иначе 0. Попытку не засчитывает. */
  wait: (key: string) => number
  /** Засчитать попытку → её метка времени (для release). */
  add: (key: string) => number
  /** Вернуть попытку, засчитанную add с этой меткой (резерв под проверку, которая оказалась удачной). Нет такой — ничего. */
  release: (key: string, at: number) => void
}

/** Не больше limit попыток за windowS секунд на ключ (адрес или почта). now — секунды, монотонные; подменяется тестом. */
export function createThrottle(limit: number, windowS: number, now: () => number = defaultNow): Throttle {
  const hits = new Map<string, number[]>()
  const sweep = { at: -Infinity }

  /** Выбросить попытки старше окна; пустой ключ забыть. */
  function fresh(key: string, at: number) {
    const queue = hits.get(key)
    if (!queue) return undefined
    while (queue.length && at - (queue[0] ?? at) > windowS) queue.shift()
    if (!queue.length) {
      hits.delete(key)
      return undefined
    }
    return queue
  }

  return {
    wait(key) {
      const at = now()
      const queue = fresh(key, at)
      return queue && queue.length >= limit ? windowS - (at - (queue[0] ?? at)) : 0
    },
    add(key) {
      const at = now()
      // ключи, к которым больше не приходят, иначе копились бы вечно; обход всей таблицы — не на каждое добавление,
      // а не чаще раза в десятую долю окна; сверх MAX_KEYS — вытеснить самые давние
      if (hits.size >= SWEEP_AT && at - sweep.at >= windowS / 10) {
        sweep.at = at
        for (const stale of [...hits.keys()]) fresh(stale, at)
      }
      for (const oldest of hits.keys()) {
        if (hits.size < MAX_KEYS) break
        hits.delete(oldest)
      }
      const queue = fresh(key, at) ?? []
      queue.push(at)
      hits.set(key, queue)
      return at
    },
    release(key, at) {
      const queue = hits.get(key)
      const index = queue ? queue.lastIndexOf(at) : -1
      if (queue && index >= 0) queue.splice(index, 1)
      if (queue && !queue.length) hits.delete(key)
    },
  }
}

/** Одновременных дел на ключ не больше limit: enter — занять место (false — мест нет), leave — освободить. */
export interface Gate {
  enter: (key: string) => boolean
  leave: (key: string) => void
}

export function createGate(limit: number): Gate {
  const busy = new Map<string, number>()
  return {
    enter(key) {
      const n = busy.get(key) ?? 0
      if (n >= limit) return false
      busy.set(key, n + 1)
      return true
    },
    leave(key) {
      const n = (busy.get(key) ?? 0) - 1
      if (n > 0) busy.set(key, n)
      else busy.delete(key)
    },
  }
}

/** Не больше limit дел одновременно на весь процесс; остальные ждут своей очереди (не больше waiting), сверх — отказ.
 *  acquire → true (место занято, потом release) или false (очередь полна). */
export interface Semaphore {
  acquire: () => Promise<boolean>
  release: () => void
}

export function createSemaphore(limit: number, waiting: number): Semaphore {
  const state = { busy: 0 }
  const queue: (() => void)[] = []
  return {
    acquire() {
      if (state.busy < limit) {
        state.busy += 1
        return Promise.resolve(true)
      }
      if (queue.length >= waiting) return Promise.resolve(false)
      return new Promise<boolean>(resolve => queue.push(() => resolve(true)))
    },
    release() {
      const next = queue.shift()
      if (next) next()                                     // место переходит ждущему, busy не меняется
      else state.busy = Math.max(0, state.busy - 1)
    },
  }
}

/** Лимиты входа. По адресу — мягче: за NAT провайдера или шлюзом Docker с одного адреса приходят многие люди. */
export function createAuthLimits(now?: () => number) {
  return {
    failedByEmail: createThrottle(10, 15 * 60, now), // неудачные входы в одну почту
    failedByIp: createThrottle(50, 15 * 60, now), // и с одного адреса
    lettersByEmail: createThrottle(5, 60 * 60, now), // писем со ссылками на одну почту в час
    lettersByIp: createThrottle(30, 60 * 60, now),
    signupsByIp: createThrottle(30, 60 * 60, now),
    commentsBurst: createThrottle(5, 60, now), // комментариев от одного человека в минуту (используется с шага 4)
    commentsByUser: createThrottle(60, 60 * 60, now), // и в час
    // вход агентов пивоварен (WebSocket /api/agent): настоящий агент с неверным токеном переподключается не чаще раза
    // в несколько секунд и после 403 ждёт (link.py) — 30 неудач за 15 мин с адреса хватает с запасом и пресекает
    // подбор; проверок токена одновременно с адреса — не больше 10 (агентов за одним адресом — единицы), а всего — не
    // больше 3: проверка — запрос в базу, а в пуле 5 соединений (db/client.ts), два остаются обычным запросам; остальные
    // ждут очереди (после перезапуска сервиса агенты переподключаются разом), в очереди — не больше 100, сверх — 429
    agentFailsByIp: createThrottle(30, 15 * 60, now),
    agentHandshakes: createGate(10),
    agentHandshakesAll: createSemaphore(3, 100),
  }
}

export type AuthLimits = ReturnType<typeof createAuthLimits>
