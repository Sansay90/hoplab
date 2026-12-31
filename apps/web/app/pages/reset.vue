<script setup lang="ts">
// Ссылка из письма: задать новый пароль. После сохранения человек сразу вошёл.
import { useWlToast, WlAlert, WlButton, WlField } from 'legato-ui'

const auth = useAuthStore()
const drawer = useAuthDrawer()
const route = useRoute()
const toast = useWlToast()
const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''))
const form = reactive({ password: '' })
const { pending, error, run } = useAuthForm()
// checkNewPassword отдаёт ошибки в виде Nuxt UI (name необязателен) — useFormCheck ждёт name всегда
const check = useFormCheck(() => form.password, p => checkNewPassword(p).map(({ name = 'password', message }) => ({ name, message })))

async function submit() {
  if (!await run(() => auth.reset(token.value, form.password))) return
  toast.success('Пароль изменён')
  await navigateTo('/')
}
</script>

<template>
  <PagePanel id="reset">
    <template #header>
      <PageNavbar title="Новый пароль">
        <template #leading>
          <PageSidebarToggle />
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div class="m-auto w-full max-w-sm py-6">
        <template v-if="!token">
          <WlAlert tone="warning" title="Ссылка неполная">Откройте её из письма целиком или запросите новую.</WlAlert>
          <WlButton variant="primary" size="lg" block class="mt-8" @click="drawer.show('forgot')">Запросить ссылку</WlButton>
        </template>

        <template v-else>
          <h1 class="text-2xl font-semibold text-highlighted">Новый пароль</h1>
          <p class="mt-2 text-muted">После сохранения вы сразу войдёте, а входы на других устройствах закроются.</p>
          <form class="mt-8 space-y-5" novalidate @submit.prevent="check.submit(submit)">
            <WlField
              v-slot="field"
              label="Новый пароль"
              :hint="check.error('password') ? undefined : `Не короче ${PASSWORD_MIN} символов`"
              :error="check.error('password')"
            >
              <AuthPassword
                :id="field.inputId"
                v-model="form.password"
                autocomplete="new-password"
                :invalid="field.invalid"
                :aria-describedby="field.ariaDescribedby"
                :aria-invalid="field.ariaInvalid"
                @blur="check.touch('password')"
              />
            </WlField>
            <WlAlert v-if="error" tone="danger" :title="error">
              <template #action>
                <WlButton variant="link" tone="danger" size="sm" @click="drawer.show('forgot')">Запросить новую ссылку</WlButton>
              </template>
            </WlAlert>
            <WlButton type="submit" variant="primary" size="lg" block :loading="pending">Сохранить и войти</WlButton>
          </form>
        </template>
      </div>
    </template>
  </PagePanel>
</template>
