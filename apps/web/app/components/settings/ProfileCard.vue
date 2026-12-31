<script setup lang="ts">
// Профиль — то, что видят другие пивовары: аватар и ник. Почту не видит никто, кроме вас и администратора.
import { WlAlert, WlButton, WlCard, WlField, WlInput, useWlToast } from 'legato-ui'

const auth = useAuthStore()
const toast = useWlToast()
const { exec, pending } = useCommand()
const { pending: saving, error, run } = useAuthForm()

const input = ref<HTMLInputElement | null>(null)
const name = ref(auth.user?.name ?? '')
watch(() => auth.user?.name, (n) => { name.value = n ?? '' })
const changed = computed(() => !!name.value.trim() && name.value.trim() !== auth.user?.name)
// ник проверяется как раньше (checkNick): ошибка — у поля, после ухода из него или попытки сохранить.
// checkNick отдаёт FormError Nuxt UI (name необязателен) — приводим к FieldError useFormCheck
const check = useFormCheck(() => ({ name: name.value }), s => checkNick(s.name).map(e => ({ name: e.name ?? 'name', message: e.message })))

async function pick(e: Event) {
  const el = e.target as HTMLInputElement
  const file = el.files?.[0]
  el.value = ''
  if (file) await exec(() => auth.setAvatar(file), 'Аватар обновлён')
}

async function save() {
  if (await run(() => auth.setName(name.value))) toast.success('Ник сохранён')
}
</script>

<template>
  <WlCard v-if="auth.user">
    <template #title>
      <h2 class="text-xl font-semibold text-highlighted">Профиль</h2>
      <p class="mt-1 font-sans text-sm font-normal text-muted">Так вас видят другие пивовары. Почту не видит никто. Без ника под рецептами — «{{ UNKNOWN_BREWER }}».</p>
    </template>

    <div class="flex flex-wrap items-center gap-5">
      <UserAvatar :user="auth.user" class="size-20" />
      <div class="flex flex-wrap gap-2">
        <WlButton :loading="pending" @click="input?.click()">
          <template #icon><Icon name="i-lucide-camera" class="size-5" /></template>
          {{ auth.user.avatar ? 'Сменить фото' : 'Загрузить фото' }}
        </WlButton>
        <WlButton v-if="auth.user.avatar" variant="ghost" @click="exec(() => auth.removeAvatar(), 'Фото убрано')">
          <template #icon><Icon name="i-lucide-trash-2" class="size-5" /></template>
          Убрать фото
        </WlButton>
      </div>
      <input ref="input" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" @change="pick">
    </div>

    <form class="mt-6 space-y-4" novalidate @submit.prevent="check.submit(save)">
      <WlField v-slot="field" label="Ник" :hint="NICK_HELP" :error="check.error('name')">
        <div class="flex flex-wrap gap-2">
          <WlInput
            :id="field.inputId"
            v-model="name"
            size="lg"
            maxlength="24"
            class="min-w-60 flex-1"
            :invalid="field.invalid"
            :aria-describedby="field.ariaDescribedby"
            :aria-invalid="field.ariaInvalid"
            @blur="check.touch('name')"
          />
          <WlButton type="submit" variant="primary" size="lg" :disabled="!changed" :loading="saving">Сохранить</WlButton>
        </div>
      </WlField>
      <WlAlert v-if="error" tone="danger" :title="error" />
      <WlButton v-if="auth.user.name" :to="brewerPath(auth.user.name)" variant="link" class="px-0">
        <template #icon><Icon name="i-lucide-user" class="size-5" /></template>
        Моя страница
      </WlButton>
    </form>
  </WlCard>
</template>
