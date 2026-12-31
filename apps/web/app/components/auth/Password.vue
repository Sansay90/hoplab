<script setup lang="ts">
// Пароль с кнопкой «показать»: на телефоне опечатку иначе не заметить. id, aria-* и @blur от WlField уходят
// прямо на <input> (WlPasswordInput делит атрибуты сам), invalid — проп поля.
import { WlPasswordInput } from 'legato-ui'

defineProps<{ autocomplete: 'current-password' | 'new-password' }>()
const value = defineModel<string>({ required: true })
</script>

<template>
  <!-- placeholder пустой: иначе Legato подставит «Пароль» из локали, а подпись и так над полем -->
  <WlPasswordInput
    v-model="value"
    :autocomplete="autocomplete"
    placeholder=""
    size="lg"
    class="w-full"
    :pt="{ toggleButton: { class: 'auth-password-toggle' } }"
  />
</template>

<style scoped>
/* значок «показать» у Legato — 13 px, а кнопка — по размеру значка: для 40+ крупнее и с большей целью нажатия */
:deep(.auth-password-toggle) {
  min-width: 2.5rem;
  min-height: 2.5rem;
}
:deep(.auth-password-toggle svg) {
  width: 1.25rem;
  height: 1.25rem;
}
</style>
