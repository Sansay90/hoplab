<script setup lang="ts">
// Окно подтверждения для useConfirm(): WlConfirmDialog Legato и то, чего в нём нет, — список «что ещё учесть»
// и иконка на кнопке. Одно на приложение (app.vue).
import { WlButton, WlConfirmDialog } from 'legato-ui'

const extra = useConfirmExtra()
</script>

<template>
  <WlConfirmDialog>
    <template #default="{ confirmation }">
      <div class="space-y-3 text-base">
        <p v-if="confirmation.message" class="text-muted">{{ confirmation.message }}</p>
        <ul v-if="extra.items.length" class="space-y-2">
          <li v-for="(it, i) in extra.items" :key="i" class="flex gap-2">
            <Icon :name="it.icon" class="size-5 shrink-0" :class="it.tone ?? 'text-muted'" />
            <span>{{ it.text }}</span>
          </li>
        </ul>
      </div>
    </template>
    <template #footer="{ confirmation, accept, reject }">
      <WlButton size="lg" @click="reject">{{ confirmation.rejectLabel }}</WlButton>
      <WlButton variant="primary" :tone="confirmation.tone" size="lg" @click="accept">
        <template v-if="extra.icon" #icon><Icon :name="extra.icon" class="size-5" /></template>
        {{ confirmation.acceptLabel }}
      </WlButton>
    </template>
  </WlConfirmDialog>
</template>
