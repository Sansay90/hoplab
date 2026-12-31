<script setup lang="ts">
// Полоса под шапкой страницы (фильтры, вкладки): left и right по краям или default целиком. Замена UDashboardToolbar.
</script>

<template>
  <div class="flex min-h-12 shrink-0 items-center justify-between gap-1.5 overflow-x-auto border-b border-default px-4 sm:px-6">
    <slot>
      <div class="flex items-center gap-1.5">
        <slot name="left" />
      </div>
      <div class="flex items-center gap-1.5">
        <slot name="right" />
      </div>
    </slot>
  </div>
</template>
