// Звук событий варки: какой сигнал у события, звучать ли ему и сколько раз повторять сигнал того, что ждёт
// подтверждения (подсказка пивоварни, закладка). Чистые правила без таймеров и браузера — плагин уведомлений кормит их
// кадрами потока и тиками и играет то, что они вернули. Время — unix-секунды: `at` — часы агента пивоварни, `now` —
// часы этой вкладки; часы могут расходиться на минуты, поэтому возраст события считается относительно их сдвига.

export const SOUND_KINDS = ['alert', 'addition', 'end', 'problem'] as const
export type SoundKind = typeof SOUND_KINDS[number]

/** Общее правило напоминаний: сигнал звучит не больше RING_TIMES раз (первый — от события), раз в RING_MS. */
export const RING_TIMES = 4
export const RING_MS = 4_000
/** Событие старше — пропущено, пока вкладка спала (браузер заморозил фоновую вкладку, поток пришёл пачкой) или
 *  связь с пивоварней прерывалась и события дослали позже: такое событие не звучит. */
export const FRESH_S = 20
/** Повтор следом за свежим событием — только пока идёт его звон; заснувшая вкладка этот срок пропускает. */
const RING_WINDOW_S = RING_TIMES * RING_MS / 1000
/** Сдвиг часов — наименьшее (now − at) за окно: кадры, шедшие без перерыва столько секунд часов вкладки. Уменьшается
 *  сдвиг сразу, а увеличивается (часы агента поправили назад) — только по целому окну. */
export const OFFSET_WINDOW_S = 60
/** Перерыв между кадрами дольше — окно начинается заново: вкладку замораживали (пачка после неё приходит разом, её
 *  кадры опоздали) или кадров просто не было. По такому окну сдвиг не увеличивается. */
export const OFFSET_GAP_S = 30

/** Сигнал события варки; null — событие без звука. */
export function eventSound(kind: string): SoundKind | null {
  if (kind === 'alert' || kind === 'addition' || kind === 'end') return kind
  if (kind === 'error' || kind === 'offline') return 'problem'
  return null
}

/** Что ждёт подтверждения — ключ: `alert:<код подсказки>` или `addition:<минуты закладки>`. */
export type WaitKey = `alert:${string}` | `addition:${number}`

/** Ключ ожидания, о котором событие (подсказка, закладка); у остальных событий — null. */
export function eventKey(e: { kind: string; alert?: string | null; addition?: { minutes: number } | null }): WaitKey | null {
  if (e.kind === 'alert') return `alert:${e.alert ?? ''}`
  if (e.kind === 'addition' && e.addition) return `addition:${e.addition.minutes}`
  return null
}

/** Что ждёт подтверждения по снимку: подсказка, затем закладки по порядку. */
export function waitingKeys(s: { alert?: string | null; additionsPending?: { minutes: number }[] } | null | undefined): WaitKey[] {
  const keys: WaitKey[] = s?.alert ? [`alert:${s.alert}`] : []
  for (const a of s?.additionsPending ?? []) keys.push(`addition:${a.minutes}`)
  return keys
}

const keySound = (key: WaitKey): SoundKind => (key.startsWith('alert:') ? 'alert' : 'addition')

/** Звон по одному ожиданию. */
interface Ring {
  /** когда вкладка узнала, что оно ждёт (null — событие пришло раньше снимка) */
  since: number | null
  /** сколько сигналов прозвучало, вместе с сигналом события */
  rung: number
  /** когда прозвучало свежее событие о нём — повторы идут только следом за ним */
  heardAt: number | null
}

/** Кадры, шедшие без перерыва дольше OFFSET_GAP_S: с какого и по какой момент часов вкладки, наименьшее (now − at). */
interface OffsetWindow { from: number; to: number; min: number }

export interface Bell {
  /** сдвиг часов: наименьшее (now − at) по кадрам с временем агента — задержка доставки плюс разница часов */
  offset: number | null
  /** окно, по которому сдвиг пересчитывается (null — кадров ещё не было) */
  window: OffsetWindow | null
  /** поток (пере)подключился, а снимка ещё не было: первый снимок — из памяти сервиса, он может быть давним, и по нему
   *  о свежести не судят */
  cached: boolean
  waiting: WaitKey[]
  rings: Partial<Record<WaitKey, Ring>>
}

export const BELL_IDLE: Bell = { offset: null, window: null, cached: false, waiting: [], rings: {} }

export type BellInput
  = | { type: 'event'; kind: string; key: WaitKey | null; at: number; now: number }
    | { type: 'clock'; at: number; now: number }
    | { type: 'open'; now: number }
    | { type: 'waiting'; keys: WaitKey[]; now: number }
    | { type: 'tick'; now: number }
    | { type: 'visible'; now: number }

/** Сдвиг часов с кадром (время агента at, вкладки now): меньше прежнего — сразу; окно кадров без перерыва набрало
 *  OFFSET_WINDOW_S — сдвиг становится его минимумом (и больше прежнего, если часы агента поправили назад), окно — заново.
 *  Пачка после заморозки вкладки начинает окно с перерыва, её опоздавшие кадры сдвиг не увеличивают. */
function withClock(bell: Bell, at: number, now: number): Pick<Bell, 'offset' | 'window'> {
  if (!(at > 0)) return { offset: bell.offset, window: bell.window }
  const d = now - at
  const w = bell.window
  const window = !w || now - w.to > OFFSET_GAP_S ? { from: now, to: now, min: d } : { from: w.from, to: now, min: Math.min(w.min, d) }
  if (now - window.from >= OFFSET_WINDOW_S) return { offset: window.min, window: { from: now, to: now, min: d } }
  return { offset: Math.min(bell.offset ?? Infinity, d), window }
}

/** Следующее состояние звонка и что сыграть сейчас.
 *  - кадр с временем агента (событие, снимок) уточняет сдвиг часов — минимум (now − at) за окно OFFSET_WINDOW_S
 *    (withClock); поток переподключился — сдвиг не сбрасывается (окно поправит его само), а первый снимок после
 *    подключения сдвиг не уточняет: сервис отдаёт последний известный, он может быть давним;
 *  - событие звучит, только если свежее: (now − at) − сдвиг не больше FRESH_S. Пачка после заморозки вкладки — старая:
 *    сдвиг набран кадрами до заморозки (или первым, свежим снимком после подключения);
 *  - ожидание после свежего события о нём повторяет сигнал раз в RING_MS, всего RING_TIMES раз — у каждой подсказки и
 *    закладки свой счёт: конец программы не глушит повторы закладки «в конце кипячения»;
 *  - ожидание без свежего события (открыли страницу, вкладка проснулась, события пришли с опозданием) — один сигнал
 *    на первом тике, дальше тишина: подсказка и так на экране;
 *  - вкладка снова видна, а ожидание давнее — повторов больше нет. */
export function ringBell(bell: Bell, input: BellInput): { bell: Bell; play: SoundKind | null } {
  switch (input.type) {
    case 'clock':
      if (bell.cached) return { bell: { ...bell, cached: false }, play: null }
      return { bell: { ...bell, ...withClock(bell, input.at, input.now) }, play: null }
    case 'open':
      return { bell: { ...bell, cached: true }, play: null }
    case 'event': {
      const clock = withClock(bell, input.at, input.now)
      const { offset } = clock
      const next = { ...bell, ...clock }
      const sound = eventSound(input.kind)
      if (!sound || input.now - input.at - (offset ?? 0) > FRESH_S) return { bell: next, play: null }
      if (input.key) {
        const ring = bell.rings[input.key] ?? { since: null, rung: 0, heardAt: null }
        next.rings = { ...bell.rings, [input.key]: { ...ring, rung: ring.rung + 1, heardAt: input.now } }
      }
      return { bell: next, play: sound }
    }
    case 'waiting': {
      const rings: Bell['rings'] = {}
      for (const key of input.keys) rings[key] = { since: input.now, rung: 0, heardAt: null, ...bell.rings[key] }
      for (const key of input.keys) rings[key]!.since ??= input.now
      // о чём событие пришло раньше снимка — помним, пока свежее; подтверждённое — забываем
      for (const [key, ring] of Object.entries(bell.rings) as [WaitKey, Ring][]) {
        if (!rings[key] && ring.heardAt !== null && input.now - ring.heardAt <= FRESH_S && ring.since === null) rings[key] = ring
      }
      return { bell: { ...bell, waiting: input.keys, rings }, play: null }
    }
    case 'tick': {
      const rings = { ...bell.rings }
      let play: SoundKind | null = null
      // повтор следом за свежим событием — первому такому ожиданию
      for (const key of bell.waiting) {
        const ring = rings[key]!
        if (ring.rung < RING_TIMES && ring.heardAt !== null && input.now - ring.heardAt <= RING_WINDOW_S) {
          rings[key] = { ...ring, rung: ring.rung + 1 }
          play = keySound(key)
          break
        }
      }
      for (const key of bell.waiting) {
        const ring = rings[key]!
        if (ring.rung >= RING_TIMES || (ring.heardAt !== null && input.now - ring.heardAt <= RING_WINDOW_S)) continue
        // без свежего события: ещё не звучало — один сигнал (в этот тик ничего не звучало — сейчас, иначе на следующем),
        // уже звучало — тишина
        if (ring.rung || !play) {
          if (!ring.rung) play = keySound(key)
          rings[key] = { ...ring, rung: RING_TIMES }
        }
      }
      return { bell: { ...bell, rings }, play }
    }
    case 'visible': {
      const rings = { ...bell.rings }
      for (const key of bell.waiting) {
        const ring = rings[key]!
        // ещё не звучало — остаётся один сигнал на тике (как у любого ожидания без свежего события)
        if (ring.rung && ring.since !== null && input.now - ring.since > FRESH_S) rings[key] = { ...ring, rung: RING_TIMES }
      }
      return { bell: { ...bell, rings }, play: null }
    }
  }
}

/** Звонок ещё может зазвучать — тики нужны. */
export const bellActive = (bell: Bell) => bell.waiting.some(key => (bell.rings[key]?.rung ?? 0) < RING_TIMES)
