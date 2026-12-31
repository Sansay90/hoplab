import { describe, expect, it } from 'vitest'
import {
  BELL_IDLE, FRESH_S, OFFSET_WINDOW_S, RING_MS, RING_TIMES, bellActive, eventKey, eventSound, ringBell, waitingKeys,
  type Bell, type BellInput, type SoundKind, type WaitKey,
} from '~/utils/bell'

const TICK_S = RING_MS / 1000

/** Прогнать входы по порядку: что прозвучало (момент и сигнал) и итоговое состояние. Тики — как у плагина: раз в
 *  RING_MS, пока звонок активен (заснувшая вкладка тиков не получает — их просто нет во входах). */
function run(inputs: BellInput[], bell: Bell = BELL_IDLE) {
  const played: [number, SoundKind][] = []
  for (const input of inputs) {
    const step = ringBell(bell, input)
    bell = step.bell
    if (step.play) played.push([input.now, step.play])
  }
  return { played, bell }
}

const ticks = (from: number, n: number): BellInput[] =>
  Array.from({ length: n }, (_, i) => ({ type: 'tick', now: from + (i + 1) * TICK_S }))

/** Кадры потока: часы агента сдвинуты относительно вкладки на skew (агент = вкладка + skew); время агента — от
 *  реальной эпохи (BASE), время вкладки в тестах — короткие числа: важна только их разница. */
const BASE = 1_790_000_000
const clocks = (skew: number) => ({
  snap: (now: number): BellInput => ({ type: 'clock', at: BASE + now + skew, now }),
  ev: (kind: string, agentAgo: number, now: number, key: WaitKey | null = null): BellInput =>
    ({ type: 'event', kind, key, at: BASE + now + skew - agentAgo, now }),
})
const wait = (keys: WaitKey[], now: number): BellInput => ({ type: 'waiting', keys, now })
/** Снимки раз в 2 с с from по to (включительно) — поток во время варки. */
const snaps = (skew: number, from: number, to: number): BellInput[] =>
  Array.from({ length: Math.floor((to - from) / 2) + 1 }, (_, i) => clocks(skew).snap(from + i * 2))

describe('звук событий варки', () => {
  it('сигнал и ключ события, ключи ожиданий по снимку', () => {
    expect(eventSound('alert')).toBe('alert')
    expect(eventSound('addition')).toBe('addition')
    expect(eventSound('end')).toBe('end')
    expect(eventSound('error')).toBe('problem')
    expect(eventSound('offline')).toBe('problem')
    expect(eventSound('step')).toBeNull()
    expect(eventKey({ kind: 'alert', alert: 'malt' })).toBe('alert:malt')
    expect(eventKey({ kind: 'addition', addition: { minutes: 0 } })).toBe('addition:0')
    expect(eventKey({ kind: 'end' })).toBeNull()
    expect(waitingKeys({ alert: 'mashEnd', additionsPending: [{ minutes: 5 }, { minutes: 0 }] }))
      .toEqual(['alert:mashEnd', 'addition:5', 'addition:0'])
    expect(waitingKeys(null)).toEqual([])
  })

  it('свежая подсказка: сигнал события и повторы — всего RING_TIMES раз', () => {
    const c = clocks(0)
    // снимок с подсказкой приходит раньше события (событие — после записи в базу)
    const { played, bell } = run([
      c.snap(100), wait(['alert:malt'], 100),
      c.ev('alert', 0.1, 100.1, 'alert:malt'),
      ...ticks(100, 6),
    ])
    expect(played.map(([, k]) => k)).toEqual(Array(RING_TIMES).fill('alert'))
    expect(played.map(([t]) => t)).toEqual([100.1, 104, 108, 112])
    expect(bellActive(bell)).toBe(false)
  })

  it('событие раньше снимка — его сигнал засчитан ожиданию', () => {
    const c = clocks(0)
    const { played } = run([
      c.snap(99), c.ev('addition', 0, 100, 'addition:5'), wait(['addition:5'], 100.2), ...ticks(100.2, 6),
    ])
    expect(played).toHaveLength(RING_TIMES)
  })

  for (const skew of [-300, 300]) {
    it(`часы агента сдвинуты на ${skew > 0 ? '+' : '−'}5 мин: свежее звучит, старое — нет`, () => {
      const c = clocks(skew)
      const fresh = run([c.snap(100), c.ev('end', 0.2, 101)])
      expect(fresh.played).toEqual([[101, 'end']])
      const old = run([c.snap(100), c.ev('end', FRESH_S + 5, 101)])
      expect(old.played).toEqual([])
      // повторы свежей подсказки идут, как без сдвига
      const ring = run([c.snap(100), wait(['alert:malt'], 100), c.ev('alert', 0.1, 100.1, 'alert:malt'), ...ticks(100, 4)])
      expect(ring.played).toHaveLength(RING_TIMES)
    })
  }

  it('часы агента убежали вперёд, потом их поправили: через окно свежее снова звучит, старое — нет', () => {
    const ahead = clocks(300)
    const fixed = clocks(0)
    const before = run(snaps(300, 0, 200))
    // часы поправили — поток не прерывался; первое время события кажутся старыми (минимум ещё помнит сдвиг)
    const right = run([...snaps(0, 202, 210), fixed.ev('end', 0.2, 211)], before.bell)
    expect(right.played).toEqual([])
    expect(run([ahead.ev('end', 0.2, 211)], before.bell).played).toHaveLength(1) // по прежним часам — было бы свежим
    // не позже двух окон сдвиг восстанавливается сам, без перезагрузки страницы
    const later = 212 + 2 * OFFSET_WINDOW_S
    const healed = run(snaps(0, 212, later), right.bell)
    expect(run([fixed.ev('end', 0.2, later + 1)], healed.bell).played).toEqual([[later + 1, 'end']])
    expect(run([fixed.ev('end', FRESH_S + 5, later + 1)], healed.bell).played).toEqual([])
  })

  it('поток переподключился: сдвиг не сбрасывается, давний снимок из памяти сервиса его не уточняет', () => {
    const c = clocks(0)
    const before = run(snaps(0, 0, 200))
    // через 10 минут без связи: первый снимок — последний известный сервису, ему 10 минут; следом — задержанное событие
    const { played } = run([
      { type: 'open', now: 800 }, { type: 'clock', at: BASE + 200, now: 800 },
      c.ev('end', 590, 801), c.ev('end', 0.2, 802),
    ], before.bell)
    expect(played).toEqual([[802, 'end']])
    // без переподключения тот же давний снимок сдвиг тоже не увеличил бы (он уменьшается сразу, растёт — по окну)
    expect(run([{ type: 'clock', at: BASE + 200, now: 800 }, c.ev('end', 590, 801)], before.bell).played).toEqual([])
  })

  for (const skew of [0, 300]) {
    it(`долгая заморозка вкладки: пачка старая и после часов простоя, и после второй заморозки (сдвиг ${skew} с)`, () => {
      const c = clocks(skew)
      // до заморозки поток шёл дольше окна — сдвиг уже пересчитывался по окну
      const before = run(snaps(skew, 0, 3 * OFFSET_WINDOW_S))
      const wake = 7200
      const first = run([
        c.ev('end', 3600, wake), c.ev('addition', 600, wake + 0.01, 'addition:5'), c.ev('end', 50, wake + 0.02),
        { type: 'clock', at: BASE + wake - 40 + skew, now: wake + 0.03 },
      ], before.bell)
      expect(first.played).toEqual([])
      // вкладку снова заморозили почти сразу; вторая пачка тоже старая: опоздавшие кадры первой сдвиг не увеличили
      const again = 9000
      const second = run([c.ev('end', 60, again), c.ev('alert', FRESH_S + 1, again + 0.01)], first.bell)
      expect(second.played).toEqual([])
      expect(run([c.ev('end', 0.3, again + 1)], second.bell).played).toHaveLength(1) // живое после пачки — звучит
    })
  }

  it('без сдвига часов событие старше нескольких секунд не звучит', () => {
    const c = clocks(0)
    expect(run([c.snap(90), c.ev('end', FRESH_S + 1, 100)]).played).toEqual([])
    expect(run([c.snap(90), c.ev('end', FRESH_S - 1, 100)]).played).toHaveLength(1)
  })

  it('подтвердили — повторы прекращаются', () => {
    const c = clocks(0)
    const { played, bell } = run([
      c.snap(100), wait(['alert:malt'], 100), c.ev('alert', 0, 100, 'alert:malt'),
      { type: 'tick', now: 104 }, wait([], 105), { type: 'tick', now: 108 },
    ])
    expect(played).toHaveLength(2)
    expect(bellActive(bell)).toBe(false)
  })

  for (const skew of [0, -300, 300]) {
    it(`вкладка скрыта → пачка событий → вкладка видна: не больше одного сигнала (сдвиг часов ${skew} с)`, () => {
      const c = clocks(skew)
      // вкладка была видна (кадры шли — сдвиг набран), потом её скрыли и браузер заморозил: тиков и потока нет;
      // через 10 минут вкладка оживает, поток отдаёт накопленное пачкой — подсказку, закладку, конец и их снимки
      const wake = 700
      const { played, bell } = run([
        c.snap(90), c.snap(100),
        c.ev('alert', wake - 150, wake, 'alert:malt'),
        { type: 'clock', at: BASE + 160 + skew, now: wake },
        wait(['alert:malt'], wake),
        c.ev('addition', wake - 400, wake + 0.01, 'addition:5'),
        c.ev('end', wake - 650, wake + 0.02),
        { type: 'visible', now: wake + 0.05 },
        c.snap(wake + 0.1),
        ...ticks(wake, 6),
      ])
      expect(played).toEqual([[wake + TICK_S, 'alert']])
      expect(bellActive(bell)).toBe(false)
    })
  }

  it('звон шёл, когда вкладку заморозили: после возврата он не возобновляется', () => {
    const c = clocks(0)
    const { played, bell } = run([
      c.snap(100), wait(['addition:5'], 100), c.ev('addition', 0, 100, 'addition:5'),
      { type: 'tick', now: 104 },
      // заморозка; через 10 минут — накопленный тик таймера и возврат на вкладку, в любом порядке
      { type: 'tick', now: 700 },
      { type: 'visible', now: 700.1 },
      ...ticks(700.1, 4),
    ])
    expect(played.map(([t]) => t)).toEqual([100, 104])
    expect(bellActive(bell)).toBe(false)
  })

  it('возврат на вкладку при давней подсказке, которая уже звучала, — тишина', () => {
    const c = clocks(0)
    const start = run([c.snap(100), wait(['alert:malt'], 100), c.ev('alert', 0, 100, 'alert:malt')])
    const { played } = run([{ type: 'visible', now: 100 + FRESH_S + 5 }, ...ticks(125, 4)], start.bell)
    expect(played).toEqual([])
  })

  it('короткий уход с вкладки посреди звона его не обрывает', () => {
    const c = clocks(0)
    const { played } = run([
      c.snap(100), wait(['alert:malt'], 100), c.ev('alert', 0, 100, 'alert:malt'),
      { type: 'tick', now: 104 }, { type: 'visible', now: 106 }, { type: 'tick', now: 108 }, { type: 'tick', now: 112 },
    ])
    expect(played).toHaveLength(RING_TIMES)
  })

  it('открыли страницу, а подсказка уже ждёт, — один сигнал', () => {
    const { played } = run([clocks(0).snap(100), wait(['alert:malt'], 100), ...ticks(100, 6)])
    expect(played).toEqual([[104, 'alert']])
  })

  describe('конец программы не глушит повторы закладки «в конце кипячения»', () => {
    const expected = (played: [number, SoundKind][]) => {
      expect(played.filter(([, k]) => k === 'addition')).toHaveLength(RING_TIMES)
      expect(played.filter(([, k]) => k === 'end')).toHaveLength(1)
    }

    it('снимок раньше событий', () => {
      const c = clocks(0)
      const { played, bell } = run([
        c.snap(100), wait(['addition:0'], 100),
        c.ev('addition', 0.1, 100.1, 'addition:0'), c.ev('end', 0.1, 100.2),
        ...ticks(100, 6),
      ])
      expected(played)
      expect(bellActive(bell)).toBe(false)
    })

    it('снимок позже событий', () => {
      const c = clocks(0)
      const { played, bell } = run([
        c.snap(99), c.ev('addition', 0.1, 100.1, 'addition:0'), c.ev('end', 0.1, 100.2),
        wait(['addition:0'], 100.3),
        ...ticks(100.3, 6),
      ])
      expected(played)
      expect(bellActive(bell)).toBe(false)
    })
  })

  it('у каждой закладки свой счёт: новая закладка звенит своё, давняя — молчит', () => {
    const c = clocks(0)
    const { played } = run([
      c.snap(100), wait(['addition:10'], 100), c.ev('addition', 0, 100, 'addition:10'), ...ticks(100, 4),
      // через 5 минут — следующая закладка, а первую так и не подтвердили
      c.snap(400), wait(['addition:10', 'addition:5'], 400), c.ev('addition', 0, 400, 'addition:5'), ...ticks(400, 6),
    ])
    expect(played.map(([t]) => t)).toEqual([100, 104, 108, 112, 400, 404, 408, 412])
  })
})
