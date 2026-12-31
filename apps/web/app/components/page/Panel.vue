<script setup lang="ts">
// Страница в каркасе (AppShell): шапка (PageNavbar), прокручиваемое тело и низ. Замена UDashboardPanel с теми же
// слотами — header, body, footer; default заменяет всё. id — для совместимости разметки, на поведение не влияет.
defineProps<{ id?: string }>()
</script>

<template>
  <section class="flex min-h-0 min-w-0 flex-1 flex-col" :data-panel="id">
    <slot>
      <slot name="header" />
      <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:gap-6 sm:p-6">
        <slot name="body" />
      </div>
      <slot name="footer" />
    </slot>
  </section>
</template>
