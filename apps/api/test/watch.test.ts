// Что хаб рассказывает людям (brewery/watch.ts; service/app/push/pusher.py, message и watch; main.py — потоки): push
// по событиям варки, вкладкам — state, event и brew; владелец неизвестен (агент не подключался после запуска сервиса)
// — молчим. Без базы и сети: хаб — подмена.
import { describe, expect, it } from 'vitest'
import { eventPush, relay } from '../src/brewery/watch'
import type { BusMessage } from '../src/events'
import { createGate } from '../src/throttle'
import { createPushOutbox } from './helpers'

const slot = (minutes: number, items = [{ minutes, kind: 'hop' as const, name: 'Citra', amount: 30, unit: 'g' as const, whirlpool: null }]) =>
  ({ minutes, items, label: items.length ? 'Citra 30 г' : '' })

describe('push по событиям варки', () => {
  it('подсказка — с кнопкой «Подтвердить» и срочно; неизвестная подсказка — её текст', () => {
    expect(eventPush({ kind: 'alert', text: 'x', at: 1, alert: 'mashEnd' }, true)).toEqual({
      title: 'Затирание закончено', body: 'Выньте солодовую корзину и подтвердите', tag: 'alert', urgent: true,
      action: { title: 'Подтвердить', path: '/api/alert/confirm' },
    })
    expect(eventPush({ kind: 'alert', text: 'Проверьте воду', at: 1, alert: 'E7' }, false)).toMatchObject({ title: 'Нужно подтверждение', body: 'Проверьте воду' })
  })

  it('закладка — с кнопкой «Заложил» по её минутам; в конце кипячения и без состава — свои тексты', () => {
    expect(eventPush({ kind: 'addition', text: 'x', at: 1, addition: slot(10) }, true)).toEqual({
      title: 'Заложите: Citra 30 г', body: 'За 10 мин до конца кипячения', tag: 'addition-10', urgent: true,
      action: { title: 'Заложил', path: '/api/additions/10/ack' },
    })
    expect(eventPush({ kind: 'addition', text: 'x', at: 1, addition: slot(0, []) }, true)).toMatchObject({ title: 'Время закладки', body: 'В конце кипячения' })
    expect(eventPush({ kind: 'addition', text: 'x', at: 1 }, true)).toBeNull()
  })

  it('конец, ошибка; «нет связи» и «выключена» — только во время варки; остальное — молча', () => {
    expect(eventPush({ kind: 'end', text: 'x', at: 1 }, false)).toEqual({ title: 'Программа завершена', body: 'Сусло готово к охлаждению', tag: 'end' })
    expect(eventPush({ kind: 'error', text: 'E2', at: 1 }, false)).toEqual({ title: 'Ошибка пивоварни', body: 'E2', tag: 'problem', urgent: true })
    expect(eventPush({ kind: 'offline', text: 'x', at: 1 }, true)).toMatchObject({ title: 'Пивоварня не в сети', tag: 'problem' })
    expect(eventPush({ kind: 'offline', text: 'x', at: 1 }, false)).toBeNull()
    expect(eventPush({ kind: 'powerOff', text: 'x', at: 1 }, true)).toMatchObject({ title: 'Пивоварня выключена' })
    expect(eventPush({ kind: 'powerOff', text: 'x', at: 1 }, false)).toBeNull()
    for (const kind of ['step', 'added', 'alertCleared', 'online', 'start']) expect(eventPush({ kind, text: 'x', at: 1 }, true)).toBeNull()
  })
})

describe('вкладкам и push — владельцу пивоварни', () => {
  function setup(owner: string | undefined) {
    const published: [string, BusMessage][] = []
    const push = createPushOutbox()
    const deps = {
      events: { publish: (userId: string, message: BusMessage) => published.push([userId, message]), subscribe: () => () => undefined, close: () => undefined },
      pusher: push.pusher,
      hub: { owner: () => owner } as never,
    }
    return { deps, published, sent: push.sent }
  }
  const snap = { online: true } as never

  it('state и event — вкладкам владельца, событие — ещё и push', () => {
    const { deps, published, sent } = setup('u1')
    relay(deps, 'd1', { type: 'state', data: snap })
    relay(deps, 'd1', { type: 'event', data: { kind: 'end', text: 'x', at: 1 }, brewing: true })
    expect(published).toEqual([['u1', { type: 'state', data: snap }], ['u1', { type: 'event', data: { kind: 'end', text: 'x', at: 1 } }]])
    expect(sent).toEqual([{ userId: 'u1', note: { title: 'Программа завершена', body: 'Сусло готово к охлаждению', tag: 'end' } }])
  })

  it('владелец неизвестен (агент не подключался после запуска сервиса) — ни вкладкам, ни push', () => {
    const { deps, published, sent } = setup(undefined)
    relay(deps, 'd1', { type: 'state', data: snap })
    relay(deps, 'd1', { type: 'event', data: { kind: 'end', text: 'x', at: 1 }, brewing: true })
    expect(published).toEqual([])
    expect(sent).toEqual([])
  })

  it('партия изменилась — brew её пивовару (известен и без агента)', () => {
    const { deps, published } = setup(undefined)
    relay(deps, 'd1', { type: 'brew', userId: 'u2', data: { id: 'b1' } })
    expect(published).toEqual([['u2', { type: 'brew', data: { id: 'b1' } }]])
  })
})

describe('одновременные проверки токена агента', () => {
  it('не больше предела на адрес; освободили — снова можно', () => {
    const gate = createGate(2)
    expect([gate.enter('a'), gate.enter('a'), gate.enter('a'), gate.enter('b')]).toEqual([true, true, false, true])
    gate.leave('a')
    expect(gate.enter('a')).toBe(true)
    gate.leave('x')                                   // лишний leave не ломает счёт
    expect(gate.enter('x')).toBe(true)
  })
})
