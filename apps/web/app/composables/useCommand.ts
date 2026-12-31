import { useWlToast } from 'legato-ui'

/** Ошибку запроса — тостом: нет связи или текст сервиса. errors — error из useFetch / useAsyncData:
 *  их ошибки показываются сами, как у команд. Тосты — сервис Legato (WlToast в app.vue). */
export function useErrorToast(...errors: Ref<unknown>[]) {
  const toast = useWlToast()
  const auth = useAuthStore()

  function show(e: unknown) {
    if (auth.expiredOn && errorStatus(e) === 401) return       // вход истёк — об этом говорит панель входа
    const offline = isOffline(e)
    toast.error(offline ? 'Нет связи с сервисом' : 'Не получилось', { detail: offline ? 'Попробуйте чуть позже.' : errorText(e) })
  }

  for (const error of errors) {
    watch(error, e => e && show(e))
    // ошибка уже есть — пришла с отрисованной на сервере страницей: тост — когда страница оживёт, не во время сверки
    if (import.meta.client && error.value) onNuxtReady(() => show(error.value))
  }
  return show
}

/** Выполнить действие (запрос, изменяющий данные) с индикатором и тостом: успех — коротко, ошибка — текстом сервиса. */
export function useCommand() {
  const toast = useWlToast()
  const showError = useErrorToast()
  const pending = ref(false)

  async function exec<T>(action: () => Promise<T>, success?: string): Promise<T | undefined> {
    pending.value = true
    try {
      const result = await action()
      if (success) toast.success(success)
      return result
    } catch (e) {
      showError(e)
      return undefined
    } finally {
      pending.value = false
    }
  }

  return { exec, pending }
}
