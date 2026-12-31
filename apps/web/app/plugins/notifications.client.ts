import type { BrewEvent } from '~/types'
import { BELL_IDLE, RING_MS, bellActive, ringBell, type BellInput } from '~/utils/bell'

/** Звук на события варки и напоминание, пока подсказка не подтверждена — на любой странице. Когда звучать —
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

    brewery.$onAction(({ name, args }) => {
      if (name !== 'pushEvent') return
      const e = args[0] as BrewEvent
      feed({ type: 'event', kind: e.kind, at: e.at, now: nowS() })
      // подтвердили в приложении — системное уведомление больше не нужно
      if (e.kind === 'added' && e.addition) push.close(`addition-${e.addition.minutes}`)
      else if (e.kind === 'alertCleared') push.close('alert')
    })

    // подсказка пивоварни или закладка хмеля без подтверждения — сигнал повторяется, всего не больше RING_TIMES раз,
    // дальше тишина: подтверждения ждёт сама пивоварня
    const waiting = computed(() => (brewery.snapshot?.alert ? 'alert' : brewery.snapshot?.additionsPending.length ? 'addition' : null))
    watch(waiting, kind => feed({ type: 'waiting', waiting: kind, now: nowS() }))

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') feed({ type: 'visible', now: nowS() })
    })
  },
})
