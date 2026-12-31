import type { BrewEvent, Snapshot } from '~/types'
import { BELL_IDLE, RING_MS, bellActive, eventKey, ringBell, waitingKeys, type BellInput } from '~/utils/bell'

/** Звук на события варки и напоминание, пока подсказка или закладка не подтверждена — на любой странице. Когда звучать —
 *  решает ringBell (utils/bell.ts): старые события (вкладка спала) молчат, повторы — только следом за свежим событием. */
export default defineNuxtPlugin({
  name: 'notifications',
  dependsOn: ['brewery-stream'],
  setup() {
    const brewery = useBreweryStore()
    const sound = useSound()
    const push = usePush()

    let bell = BELL_IDLE
    let timer: ReturnType<typeof setInterval> | undefined
    const nowS = () => Date.now() / 1000

    function feed(input: BellInput) {
      const step = ringBell(bell, input)
      bell = step.bell
      if (step.play) sound.play(step.play)
      if (bellActive(bell)) {
        timer ??= setInterval(() => feed({ type: 'tick', now: nowS() }), RING_MS)
        return
      }
      clearInterval(timer)
      timer = undefined
    }

    const offAction = brewery.$onAction(({ name, args }) => {
      // снимок несёт время агента (timer.at) — по нему вкладка узнаёт сдвиг часов
      if (name === 'applySnapshot') feed({ type: 'clock', at: (args[0] as Snapshot).timer.at, now: nowS() })
      // поток (пере)подключился — сдвиг часов набирается заново: часы агента могли поправить, пока связи не было
      if (name === 'setConnected' && args[0] === true) feed({ type: 'open', now: nowS() })
      if (name !== 'pushEvent') return
      const e = args[0] as BrewEvent
      feed({ type: 'event', kind: e.kind, key: eventKey(e), at: e.at, now: nowS() })
      // подтвердили в приложении — системное уведомление больше не нужно
      if (e.kind === 'added' && e.addition) push.close(`addition-${e.addition.minutes}`)
      else if (e.kind === 'alertCleared') push.close('alert')
    })

    // подсказка пивоварни или закладка без подтверждения — сигнал повторяется, всего не больше RING_TIMES раз,
    // дальше тишина: подтверждения ждёт сама пивоварня
    const waiting = computed(() => waitingKeys(brewery.snapshot).join(' '))
    const stopWatch = watch(waiting, () => feed({ type: 'waiting', keys: waitingKeys(brewery.snapshot), now: nowS() }))

    const onVisible = () => {
      if (document.visibilityState === 'visible') feed({ type: 'visible', now: nowS() })
    }
    document.addEventListener('visibilitychange', onVisible)

    // повторная инициализация (горячая замена модуля) — старые подписки и таймер снимаем
    if (import.meta.hot) {
      import.meta.hot.dispose(() => {
        document.removeEventListener('visibilitychange', onVisible)
        offAction()
        stopWatch()
        clearInterval(timer)
      })
    }
  },
})
