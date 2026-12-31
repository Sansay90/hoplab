<script setup lang="ts">
// Вход, регистрация и «забыли пароль» — в выдвижной панели поверх страницы: человек не теряет, где был.
import { useWlToast, WlAlert, WlButton, WlDrawer, WlField, WlInput } from 'legato-ui'

const auth = useAuthStore()
const toast = useWlToast()
const { open, mode, next } = useAuthDrawer()
const { pending, error, run } = useAuthForm()

const form = reactive({ email: '', password: '', name: '' })
const sent = ref('')                               // «забыли пароль»: на какую почту ушла ссылка

const TITLES = { login: 'Вход', register: 'Регистрация', forgot: 'Новый пароль' }
const DESCRIPTIONS = {
  login: 'Рецепты, варки и пивоварня — после входа.',
  register: 'Бесплатно, нужна только почта.',
  forgot: 'Пришлём на почту ссылку, по которой можно задать новый пароль.',
}

function validate(s: typeof form) {
  if (mode.value === 'forgot') return checkEmail(s.email)
  if (mode.value === 'register') return [...checkEmail(s.email), ...(s.name.trim() ? checkNick(s.name) : []), ...checkNewPassword(s.password)]
  return [...checkEmail(s.email), ...(s.password ? [] : [{ name: 'password', message: 'Введите пароль' }])]
}
// проверки отдают ошибки в виде Nuxt UI (name необязателен) — useFormCheck ждёт name всегда
const check = useFormCheck(() => ({ ...form }), s => validate(s).map(({ name = '', message }) => ({ name, message })))

// панель открыли заново или сменили вход ↔ регистрацию — ошибки спрятаны до касания
watch([open, mode], () => {
  error.value = ''
  sent.value = ''
  form.password = ''
  check.reset()
})

async function done() {
  open.value = false
  if (next.value) await navigateTo(next.value)
}

async function submit() {
  if (mode.value === 'login') {
    if (await run(() => auth.login(form.email, form.password))) await done()
  } else if (mode.value === 'register') {
    if (!await run(() => auth.register(form.email, form.password, form.name))) return
    toast.success('Аккаунт создан', { detail: `Ссылка для подтверждения почты — в письме на ${auth.user?.email}.` })
    await done()
  } else if (await run(() => auth.forgot(form.email))) {
    sent.value = form.email.trim()
  }
}
</script>

<template>
  <WlDrawer v-model:visible="open" :header="TITLES[mode]" width="28rem" initial-focus="input">
    <!-- текст панели у Legato — 13,5 px; для 40+ — 16, как на страницах -->
    <div class="text-base">
      <p class="mb-6 text-muted">{{ DESCRIPTIONS[mode] }}</p>
      <WlAlert v-if="auth.unreachable" class="mb-6" tone="danger" title="Нет связи с сервисом">Попробуйте чуть позже.</WlAlert>
      <WlAlert v-else-if="auth.expiredOn && mode === 'login'" class="mb-6" tone="warning" title="Вход истёк">
        Войдите снова — открытая страница и несохранённые правки останутся.
      </WlAlert>

      <div v-if="sent" class="space-y-6">
        <div class="flex gap-3">
          <Icon name="i-lucide-mail-check" class="mt-0.5 size-5 shrink-0 text-primary" />
          <p class="text-default">
            Если <span class="font-medium text-highlighted">{{ sent }}</span> зарегистрирована, письмо со ссылкой для нового
            пароля уже там. Ссылка действует час.
          </p>
        </div>
        <WlButton variant="soft" size="lg" block @click="mode = 'login'">Ко входу</WlButton>
      </div>

      <form v-else class="space-y-5" novalidate @submit.prevent="check.submit(submit)">
        <WlField v-slot="field" label="Почта" :error="check.error('email')">
          <WlInput
            :id="field.inputId"
            v-model="form.email"
            type="email"
            autocomplete="email"
            size="lg"
            class="w-full"
            :invalid="field.invalid"
            :aria-describedby="field.ariaDescribedby"
            :aria-invalid="field.ariaInvalid"
            @blur="check.touch('email')"
          />
        </WlField>
        <!-- подсказка — пока нет ошибки, как было у UFormField: иначе «Не короче 8 символов» стоит дважды -->
        <WlField
          v-if="mode === 'register'"
          v-slot="field"
          label="Ник"
          :hint="check.error('name') ? undefined : NICK_OPTIONAL_HELP"
          :error="check.error('name')"
        >
          <WlInput
            :id="field.inputId"
            v-model="form.name"
            autocomplete="nickname"
            size="lg"
            class="w-full"
            maxlength="24"
            :invalid="field.invalid"
            :aria-describedby="field.ariaDescribedby"
            :aria-invalid="field.ariaInvalid"
            @blur="check.touch('name')"
          />
        </WlField>
        <!-- «Забыли пароль?» — справа от подписи, но не внутри <label> (кнопке там не место) -->
        <div v-if="mode !== 'forgot'" class="relative">
          <WlField
            v-slot="field"
            label="Пароль"
            :hint="mode === 'register' && !check.error('password') ? `Не короче ${PASSWORD_MIN} символов` : undefined"
            :error="check.error('password')"
          >
            <AuthPassword
              :id="field.inputId"
              v-model="form.password"
              :autocomplete="mode === 'register' ? 'new-password' : 'current-password'"
              :invalid="field.invalid"
              :aria-describedby="field.ariaDescribedby"
              :aria-invalid="field.ariaInvalid"
              @blur="check.touch('password')"
            />
          </WlField>
          <WlButton v-if="mode === 'login'" variant="link" size="sm" class="absolute top-0 right-0 h-auto min-h-0 p-0" @click="mode = 'forgot'">
            Забыли пароль?
          </WlButton>
        </div>
        <WlAlert v-if="error" tone="danger" :title="error" />
        <WlButton type="submit" variant="primary" size="lg" block :loading="pending">
          {{ { login: 'Войти', register: 'Зарегистрироваться', forgot: 'Прислать ссылку' }[mode] }}
        </WlButton>
      </form>
    </div>

    <template #footer>
      <p class="flex w-full flex-wrap items-center gap-x-1.5 text-base text-muted">
        <template v-if="mode === 'login'">
          Нет аккаунта?
          <WlButton variant="link" class="h-auto min-h-0 p-0 font-medium" @click="mode = 'register'">Зарегистрироваться</WlButton>
        </template>
        <template v-else>
          {{ mode === 'register' ? 'Уже есть аккаунт?' : 'Вспомнили пароль?' }}
          <WlButton variant="link" class="h-auto min-h-0 p-0 font-medium" @click="mode = 'login'">Войти</WlButton>
        </template>
      </p>
    </template>
  </WlDrawer>
</template>
