// Лимиты попыток: от подбора пароля и спама письмами. Счёт — в памяти процесса: перезапуск его сбрасывает
// (service/app/auth/throttle.py). Состояние живёт в объекте, который создаёт main.ts и кладёт в deps.

const SWEEP_AT = 10_000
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
      // ключи, к которым больше не приходят, иначе копились бы вечно
      if (hits.size >= SWEEP_AT) for (const stale of [...hits.keys()]) fresh(stale, at)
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
    // подбор; проверок токена одновременно с адреса — не больше 10 (агентов за одним адресом — единицы)
    agentFailsByIp: createThrottle(30, 15 * 60, now),
    agentHandshakes: createGate(10),
  }
}

export type AuthLimits = ReturnType<typeof createAuthLimits>
