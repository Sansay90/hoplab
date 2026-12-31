// Звук событий варки: какой сигнал у события, звучать ли ему и сколько раз повторять сигнал подсказки, которая ждёт
// подтверждения. Чистые правила без таймеров и браузера — плагин уведомлений кормит их событиями и тиками и играет то,
// что они вернули. Время — unix-секунды: у события — часы пивоварни (`at`), остальное — часы этой вкладки.

export const SOUND_KINDS = ['alert', 'addition', 'end', 'problem'] as const
export type SoundKind = typeof SOUND_KINDS[number]

/** Общее правило напоминаний: сигнал звучит не больше RING_TIMES раз (первый — от события), раз в RING_MS. */
export const RING_TIMES = 4
export const RING_MS = 4_000
/** Событие старше — пропущено, пока вкладка спала (браузер заморозил фоновую вкладку, поток пришёл пачкой) или
 *  связь с пивоварней прерывалась и события дослали позже: такое событие не звучит. */
export const FRESH_S = 20

/** Сигнал события варки; null — событие без звука. */
export function eventSound(kind: string): SoundKind | null {
  if (kind === 'alert' || kind === 'addition' || kind === 'end') return kind
  if (kind === 'error' || kind === 'offline') return 'problem'
  return null
}

/** Что ждёт подтверждения в пивоварне: подсказка или закладка. */
export type Waiting = 'alert' | 'addition' | null

export interface Bell {
  waiting: Waiting
  /** когда вкладка узнала об этом ожидании */
  since: number
  /** сколько сигналов по нему прозвучало, вместе с сигналом события */
  rung: number
  /** последнее прозвучавшее свежее событие: повторы идут только следом за ним — пивовар слышит «живой» звон */
  heard: { kind: SoundKind; at: number } | null
}

export const BELL_IDLE: Bell = { waiting: null, since: 0, rung: 0, heard: null }

export type BellInput
  = | { type: 'event'; kind: string; at: number; now: number }
    | { type: 'waiting'; waiting: Waiting; now: number }
    | { type: 'tick'; now: number }
    | { type: 'visible'; now: number }

/** Повтор следом за свежим событием — только пока идёт его звон; заснувшая вкладка этот срок пропускает. */
const ringing = (bell: Bell, now: number) =>
  bell.heard !== null && bell.heard.kind === bell.waiting && now - bell.heard.at <= RING_TIMES * RING_MS / 1000

/** Следующее состояние звонка и что сыграть сейчас.
 *  - событие звучит, только если свежее (не старше FRESH_S);
 *  - ожидание после свежего события своего вида повторяет сигнал раз в RING_MS, всего RING_TIMES раз;
 *  - ожидание без свежего события (открыли страницу, вкладка проснулась, события пришли с опозданием) — один сигнал
 *    на первом тике, дальше тишина: подсказка и так на экране;
 *  - вкладка снова видна, а ожидание давнее — повторов больше нет, и не больше одного сигнала, если ещё не звучало. */
export function ringBell(bell: Bell, input: BellInput): { bell: Bell; play: SoundKind | null } {
  switch (input.type) {
    case 'event': {
      const sound = eventSound(input.kind)
      if (!sound || input.now - input.at > FRESH_S) return { bell, play: null }
      const heard = { kind: sound, at: input.now }
      return { bell: { ...bell, heard, rung: sound === bell.waiting ? bell.rung + 1 : bell.rung }, play: sound }
    }
    case 'waiting': {
      if (input.waiting === bell.waiting) return { bell, play: null }
      const next = { ...bell, waiting: input.waiting, since: input.now, rung: 0 }
      // событие пришло раньше снимка с ожиданием — его сигнал засчитан этому ожиданию
      if (next.heard && next.heard.kind === next.waiting && input.now - next.heard.at <= FRESH_S) next.rung = 1
      return { bell: next, play: null }
    }
    case 'tick': {
      if (!bell.waiting || bell.rung >= RING_TIMES) return { bell, play: null }
      if (ringing(bell, input.now)) return { bell: { ...bell, rung: bell.rung + 1 }, play: bell.waiting }
      // ожидание без свежего события — один сигнал (если ещё не звучал), дальше тишина
      return { bell: { ...bell, rung: RING_TIMES }, play: bell.rung ? null : bell.waiting }
    }
    case 'visible': {
      // ещё не звучало — остаётся один сигнал на тике (как у любого ожидания без свежего события)
      if (!bell.waiting || input.now - bell.since <= FRESH_S || !bell.rung) return { bell, play: null }
      return { bell: { ...bell, rung: RING_TIMES }, play: null }
    }
  }
}

/** Звонок ещё может зазвучать — тики нужны. */
export const bellActive = (bell: Bell) => bell.waiting !== null && bell.rung < RING_TIMES
