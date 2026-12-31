<script setup lang="ts">
// Системные уведомления — на этом устройстве (подписка браузера); о комментариях и брожении — на всех устройствах
// пользователя.
import { WlButton, WlCard, WlSwitch } from 'legato-ui'

const { $api } = useNuxtApp()
const push = usePush()
const { exec, pending } = useCommand()
const saving = useCommand()
const { data: settings, refresh } = useApi('/api/notifications/settings', { key: 'notice-settings' })

function toggle(on: boolean) {
  exec(() => (on ? push.enable() : push.disable()))
}

let latest = 0
async function save(body: { pushComments?: boolean; pushBrews?: boolean }) {
  const n = ++latest
  if (settings.value) settings.value = { ...settings.value, ...body }
  const saved = await saving.exec(() => $api('/api/notifications/settings', { method: 'PUT', body }))
  if (n !== latest) return                               // успели нажать ещё — правит последний ответ
  if (saved) settings.value = saved
  else await refresh()                                   // не сохранилось — показать, как на сервере
}
const setComments = (on: boolean) => save({ pushComments: on })
const setBrews = (on: boolean) => save({ pushBrews: on })
</script>

<template>
  <WlCard>
    <template #title>
      <h2 class="text-xl font-semibold text-highlighted">Уведомления</h2>
      <p class="mt-1 font-sans text-sm font-normal text-muted">Подсказки, закладки, конец программы, комментарии, ответы и брожение — даже когда приложение закрыто. Включаются для каждого устройства отдельно.</p>
    </template>
    <div class="flex flex-wrap items-center justify-between gap-4">
      <WlSwitch
        :model-value="push.state.value === 'on'"
        :disabled="push.state.value === 'unsupported' || push.state.value === 'denied'"
        :loading="pending"
        @update:model-value="toggle"
      >
        Системные уведомления
      </WlSwitch>
      <WlButton :disabled="push.state.value !== 'on'" @click="exec(push.test, 'Уведомление отправлено')">
        <template #icon><Icon name="i-lucide-send" class="size-5" /></template>
        Проверить
      </WlButton>
    </div>
    <div class="mt-5">
      <WlSwitch
        :model-value="settings?.pushComments ?? true"
        :disabled="!settings"
        :loading="saving.pending.value"
        aria-describedby="push-comments-hint"
        @update:model-value="setComments"
      >
        Комментарии и ответы
      </WlSwitch>
      <p id="push-comments-hint" class="mt-1 pl-13 text-sm text-muted">
        Комментарии к вашим рецептам и ответы вам — на все ваши устройства. На сайте они всегда есть в разделе «Уведомления».
      </p>
    </div>
    <div class="mt-4">
      <WlSwitch
        :model-value="settings?.pushBrews ?? true"
        :disabled="!settings"
        :loading="saving.pending.value"
        aria-describedby="push-brews-hint"
        @update:model-value="setBrews"
      >
        Напоминания о брожении
      </WlSwitch>
      <p id="push-brews-hint" class="mt-1 pl-13 text-sm text-muted">
        Следующий этап, сухое охмеление и конец брожения по плану рецепта — в нужный день, на все ваши устройства.
      </p>
    </div>
    <p v-if="push.state.value === 'denied'" class="mt-3 text-sm text-warning">
      Уведомления для этого сайта запрещены — разрешите их в настройках браузера.
    </p>
    <p v-else-if="push.state.value === 'unsupported'" class="mt-3 text-sm text-muted">
      Этот браузер не поддерживает уведомления.
    </p>
  </WlCard>
</template>
