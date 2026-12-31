import { useWlConfirm } from 'legato-ui'
import type { WlTone } from 'legato-ui'

/** Подтверждение: что спросить, пояснение, список «что ещё учесть» (иконка, текст, цвет-утилита) и кнопка. */
export interface ConfirmOptions {
  title: string
  description?: string
  items?: ConfirmItem[]
  confirmLabel?: string
  confirmIcon?: string
  color?: 'primary' | 'warning' | 'error'
}
export interface ConfirmItem { icon: string; text: string; tone?: string }

const TONES: Record<NonNullable<ConfirmOptions['color']>, WlTone> = { primary: 'accent', warning: 'warning', error: 'danger' }

/** Чего нет в подтверждении Legato (список и иконка кнопки) — окну AppConfirm (app.vue) через состояние Nuxt. */
export const useConfirmExtra = () => useState<{ items: ConfirmItem[]; icon?: string }>('confirm-extra', () => ({ items: [] }))

/** Спросить подтверждение окном и дождаться ответа: `if (await confirm({ title })) …`. Окно — сервис Legato
 *  (WlConfirmationService), одно на приложение: AppConfirm в app.vue. Звать в setup компонента. */
export function useConfirm() {
  const wl = useWlConfirm()
  const extra = useConfirmExtra()
  return (o: ConfirmOptions) => {
    extra.value = { items: o.items ?? [], icon: o.confirmIcon }
    return wl.confirm({
      header: o.title,
      message: o.description ?? '',
      acceptLabel: o.confirmLabel ?? 'Подтвердить',
      rejectLabel: 'Отмена',
      tone: TONES[o.color ?? 'primary'],
    })
  }
}
