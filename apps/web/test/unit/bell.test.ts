import { describe, expect, it } from 'vitest'
import { BELL_IDLE, FRESH_S, RING_MS, RING_TIMES, bellActive, eventSound, ringBell, type Bell, type BellInput, type SoundKind } from '~/utils/bell'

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

describe('звук событий варки', () => {
  it('сигнал события', () => {
    expect(eventSound('alert')).toBe('alert')
    expect(eventSound('addition')).toBe('addition')
    expect(eventSound('end')).toBe('end')
    expect(eventSound('error')).toBe('problem')
    expect(eventSound('offline')).toBe('problem')
    expect(eventSound('step')).toBeNull()
  })

  it('свежая подсказка: сигнал события и повторы — всего RING_TIMES раз', () => {
    // снимок с подсказкой приходит раньше события (событие — после записи в базу)
    const { played, bell } = run([
      { type: 'waiting', waiting: 'alert', now: 100 },
      { type: 'event', kind: 'alert', at: 100, now: 100.1 },
      ...ticks(100, 6),
    ])
    expect(played.map(([, k]) => k)).toEqual(Array(RING_TIMES).fill('alert'))
    expect(played.map(([t]) => t)).toEqual([100.1, 104, 108, 112])
    expect(bellActive(bell)).toBe(false)
  })

  it('событие раньше снимка — его сигнал засчитан ожиданию', () => {
    const { played } = run([
      { type: 'event', kind: 'addition', at: 100, now: 100 },
      { type: 'waiting', waiting: 'addition', now: 100.2 },
      ...ticks(100.2, 6),
    ])
    expect(played).toHaveLength(RING_TIMES)
  })

  it('событие старше нескольких секунд не звучит', () => {
    expect(run([{ type: 'event', kind: 'end', at: 100, now: 100 + FRESH_S + 1 }]).played).toEqual([])
    expect(run([{ type: 'event', kind: 'end', at: 100, now: 100 + FRESH_S - 1 }]).played).toHaveLength(1)
  })

  it('подтвердили — повторы прекращаются', () => {
    const { played, bell } = run([
      { type: 'waiting', waiting: 'alert', now: 100 },
      { type: 'event', kind: 'alert', at: 100, now: 100 },
      { type: 'tick', now: 104 },
      { type: 'waiting', waiting: null, now: 105 },
      { type: 'tick', now: 108 },
    ])
    expect(played).toHaveLength(2)
    expect(bellActive(bell)).toBe(false)
  })

  it('вкладка скрыта → пачка событий → вкладка видна: не больше одного сигнала', () => {
    // вкладка была видна, ничего не ждали; потом её скрыли и браузер заморозил — тиков и потока нет
    // через 10 минут вкладка оживает: поток отдаёт накопленное пачкой — подсказку, закладку, их снимки
    const wake = 700
    const { played, bell } = run([
      { type: 'event', kind: 'alert', at: 150, now: wake },
      { type: 'waiting', waiting: 'alert', now: wake },
      { type: 'event', kind: 'addition', at: 400, now: wake + 0.01 },
      { type: 'event', kind: 'end', at: 650, now: wake + 0.02 },
      { type: 'visible', now: wake + 0.05 },
      ...ticks(wake, 6),
    ])
    expect(played).toEqual([[wake + TICK_S, 'alert']])
    expect(bellActive(bell)).toBe(false)
  })

  it('звон шёл, когда вкладку заморозили: после возврата он не возобновляется', () => {
    const { played, bell } = run([
      { type: 'waiting', waiting: 'addition', now: 100 },
      { type: 'event', kind: 'addition', at: 100, now: 100 },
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
    const start = run([
      { type: 'waiting', waiting: 'alert', now: 100 },
      { type: 'event', kind: 'alert', at: 100, now: 100 },
    ])
    const { played } = run([{ type: 'visible', now: 100 + FRESH_S + 5 }, ...ticks(125, 4)], start.bell)
    expect(played).toEqual([])
  })

  it('короткий уход с вкладки посреди звона его не обрывает', () => {
    const { played } = run([
      { type: 'waiting', waiting: 'alert', now: 100 },
      { type: 'event', kind: 'alert', at: 100, now: 100 },
      { type: 'tick', now: 104 },
      { type: 'visible', now: 106 },
      { type: 'tick', now: 108 },
      { type: 'tick', now: 112 },
    ])
    expect(played).toHaveLength(RING_TIMES)
  })

  it('открыли страницу, а подсказка уже ждёт, — один сигнал', () => {
    const { played } = run([{ type: 'waiting', waiting: 'alert', now: 100 }, ...ticks(100, 6)])
    expect(played).toEqual([[104, 'alert']])
  })
})
