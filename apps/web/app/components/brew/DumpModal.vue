<script setup lang="ts">
// «Партия вылита» — веха журнала, причина — по желанию. Партия остаётся в «Моих варках» с меткой, напоминания
// прекращаются, в «сварили N раз» не идёт (logbook.py). Передумали — удалить запись в журнале.
import { WlButton, WlDialog, WlField, WlTextarea } from 'legato-ui'

const props = defineProps<{ brewId: string }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ done: [] }>()
const { $api } = useNuxtApp()
const { exec, pending } = useCommand()

const reason = ref('')
watch(open, (o) => { if (o) reason.value = '' })

async function save() {
  const entry = await exec(() => $api('/api/brews/{bid}/entries', { method: 'POST', path: { bid: props.brewId }, body: { kind: 'dumped', text: reason.value.trim() || null } }))
  if (!entry) return
  open.value = false
  emit('done')
}
</script>

<template>
  <WlDialog v-model:visible="open" header="Партия вылита?" width="32rem" fullscreen="mobile">
    <p class="mb-5 text-base text-muted">Варка останется в журнале с пометкой, напоминания прекратятся.</p>
    <WlField v-slot="field" label="Причина" optional>
      <WlTextarea
        :id="field.inputId"
        v-model="reason"
        auto-resize
        :rows="2"
        :max-rows="6"
        maxlength="2000"
        placeholder="Заражение, посторонний запах…"
        class="w-full"
        :aria-describedby="field.ariaDescribedby"
      />
    </WlField>
    <template #footer>
      <WlButton variant="ghost" size="lg" @click="open = false">Отмена</WlButton>
      <WlButton variant="primary" tone="danger" size="lg" :loading="pending" @click="save">
        <template #icon><Icon name="i-lucide-circle-x" class="size-5" /></template>
        Вылито
      </WlButton>
    </template>
  </WlDialog>
</template>
