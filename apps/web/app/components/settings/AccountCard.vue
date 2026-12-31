<script setup lang="ts">
import { WlButton, WlCard, WlTag, useWlToast } from 'legato-ui'

const auth = useAuthStore()
const toast = useWlToast()
const { exec, pending } = useCommand()

async function resendVerify() {
  if (await exec(async () => { await auth.resendVerify(); return true })) {
    toast.success('Письмо отправлено', { detail: `Ссылка — на ${auth.user?.email}.` })
  }
}
</script>

<template>
  <WlCard>
    <template #title>
      <h2 class="text-xl font-semibold text-highlighted">Аккаунт</h2>
    </template>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
      <!-- basis: на узком экране кнопки уходят на новую строку, а не сжимают почту в «bre…» -->
      <div class="min-w-0 flex-[1_1_14rem]">
        <div class="truncate text-base font-medium text-highlighted">{{ auth.user?.email }}</div>
        <div class="mt-1">
          <WlTag v-if="auth.user?.emailVerified" tone="success" icon="i-lucide-mail-check">почта подтверждена</WlTag>
          <WlTag v-else tone="warning" icon="i-lucide-mail-warning">почта не подтверждена</WlTag>
        </div>
      </div>
      <WlButton v-if="!auth.user?.emailVerified" variant="soft" :loading="pending" @click="resendVerify">
        <template #icon><Icon name="i-lucide-send" class="size-5" /></template>
        Прислать письмо ещё раз
      </WlButton>
      <WlButton variant="ghost" @click="auth.logout()">
        <template #icon><Icon name="i-lucide-log-out" class="size-5" /></template>
        Выйти
      </WlButton>
    </div>
  </WlCard>
</template>
