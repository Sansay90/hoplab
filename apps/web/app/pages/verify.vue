<script setup lang="ts">
// Ссылка из письма: подтвердить почту. Открывается и без входа.
import type { Verified } from '~/types'
import { useWlToast, WlButton, WlSpinner } from 'legato-ui'

const auth = useAuthStore()
const drawer = useAuthDrawer()
const route = useRoute()
const toast = useWlToast()
const token = typeof route.query.token === 'string' ? route.query.token : ''
const verified = ref<Verified | null>(null)
const { pending, error, run } = useAuthForm()
const resend = useAuthForm()

onMounted(() => {
  if (token) run(async () => { verified.value = await auth.verify(token) })
  else error.value = 'Ссылка неполная — откройте её из письма целиком'
})

async function sendAgain() {
  if (await resend.run(auth.resendVerify)) {
    toast.success('Письмо отправлено', { detail: `Новая ссылка — на ${auth.user?.email}.` })
  }
}
</script>

<template>
  <PagePanel id="verify">
    <template #header>
      <PageNavbar title="Подтверждение почты">
        <template #leading>
          <PageSidebarToggle />
        </template>
      </PageNavbar>
    </template>

    <template #body>
      <div class="m-auto w-full max-w-sm py-6">
        <div v-if="pending || (!verified && !error)" class="flex items-center gap-3 text-muted">
          <WlSpinner size="sm" />
          Подтверждаем почту…
        </div>

        <template v-else-if="verified">
          <div class="grid size-12 place-items-center rounded-xl bg-success/15 text-success">
            <Icon name="i-lucide-circle-check" class="size-6" />
          </div>
          <h1 class="mt-6 text-2xl font-semibold text-highlighted">Почта подтверждена</h1>
          <p class="mt-2 text-muted">{{ verified.email }}</p>
          <!-- права администратора включились не с входа этой учётки: прежние пароль и входы отозваны -->
          <template v-if="verified.passwordReset">
            <p class="mt-4 text-toned">Задайте пароль заново — «Забыли пароль» на странице входа.</p>
            <WlButton variant="primary" size="lg" block class="mt-8" @click="drawer.show('forgot')">Задать пароль</WlButton>
          </template>
          <WlButton v-else-if="auth.user" to="/recipes" variant="primary" size="lg" block class="mt-8">К рецептам</WlButton>
          <WlButton v-else variant="primary" size="lg" block class="mt-8" @click="drawer.show('login', '/recipes')">Войти</WlButton>
        </template>

        <template v-else>
          <div class="grid size-12 place-items-center rounded-xl bg-error/15 text-error">
            <Icon name="i-lucide-circle-x" class="size-6" />
          </div>
          <h1 class="mt-6 text-2xl font-semibold text-highlighted">Почту подтвердить не вышло</h1>
          <p class="mt-2 text-muted">{{ error }}</p>
          <WlButton
            v-if="auth.user && !auth.user.emailVerified"
            variant="primary"
            size="lg"
            block
            class="mt-8"
            :loading="resend.pending.value"
            @click="sendAgain"
          >
            Прислать письмо ещё раз
          </WlButton>
          <WlButton v-else-if="auth.user" to="/" variant="primary" size="lg" block class="mt-8">На главную</WlButton>
          <WlButton v-else variant="primary" size="lg" block class="mt-8" @click="drawer.show('login')">Войти</WlButton>
          <p v-if="resend.error.value" class="mt-3 text-sm text-error">{{ resend.error.value }}</p>
        </template>
      </div>
    </template>
  </PagePanel>
</template>
