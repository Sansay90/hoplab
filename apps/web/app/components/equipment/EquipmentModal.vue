<script setup lang="ts">
// Добавить оборудование: сначала вид — из каталога по группам (в окне «Сварить» — только варочные системы), затем
// название и параметры вида. Править добавленное — на его странице (pages/equipment/[id].vue).
import type { Equipment, EquipmentKindInfo } from '~/types'
import type { EquipmentValues } from '@hoplab/core'
import { equipmentBody, equipmentDefaults } from '@hoplab/core'
import { WlButton, WlDialog, WlField, WlInput } from 'legato-ui'

const props = defineProps<{ systemsOnly?: boolean }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ saved: [item: Equipment] }>()
const { $api } = useNuxtApp()
const { exec, pending } = useCommand()
const { categories } = useEquipmentKinds()

const groups = computed(() => categories.value
  .map(c => ({ ...c, kinds: c.kinds.filter(k => !props.systemsOnly || k.system) }))
  .filter(c => c.kinds.length))
const kind = ref<EquipmentKindInfo | null>(null)
const name = ref('')
const values = ref<EquipmentValues>({})
// образец проверки формы на Legato (useFormCheck): ошибка — у поля, после касания или попытки сохранить
const check = useFormCheck(() => ({ name: name.value }), s => (s.name.trim() ? [] : [{ name: 'name', message: 'Введите название' }]))

watch(open, (on) => {
  if (!on) return
  kind.value = null
  name.value = ''
  values.value = {}
  check.reset()
})

function choose(k: EquipmentKindInfo) {
  kind.value = k
  name.value = k.label
  values.value = equipmentDefaults(k)
}

async function save() {
  const k = kind.value!
  const body = { kind: k.id, name: name.value.trim(), ...equipmentBody(k, values.value) }
  const saved = await exec(() => $api('/api/equipment', { method: 'POST', body }), 'Оборудование добавлено')
  if (!saved) return
  emit('saved', saved)
  open.value = false
}
</script>

<template>
  <WlDialog v-model:visible="open" header="Добавить оборудование" width="44rem" fullscreen="mobile">
    <p class="mb-5 text-base text-muted">{{ kind ? kind.label : systemsOnly ? 'На чём вы варите?' : 'Что добавить?' }}</p>
    <div v-if="!kind" class="space-y-6">
      <section v-for="g in groups" :key="g.id">
        <h3 class="mb-2 text-sm font-medium tracking-wider text-muted uppercase">{{ g.label }}</h3>
        <div class="grid gap-2 sm:grid-cols-2">
          <button
            v-for="k in g.kinds"
            :key="k.id"
            type="button"
            class="flex items-start gap-3 rounded-xl border border-default bg-default p-3 text-left transition hover:border-accented hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
            @click="choose(k)"
          >
            <span class="grid size-11 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
              <Icon :name="equipmentIcon(k.id)" class="size-6" />
            </span>
            <span class="min-w-0">
              <span class="block text-base font-semibold text-highlighted">{{ k.label }}</span>
              <span class="mt-0.5 block text-sm text-muted">{{ k.hint }}</span>
            </span>
          </button>
        </div>
      </section>
    </div>
    <form v-else id="equipment-form" class="space-y-4" novalidate @submit.prevent="check.submit(save)">
      <WlField v-slot="field" label="Название" required :error="check.error('name')">
        <WlInput
          :id="field.inputId"
          v-model="name"
          size="lg"
          maxlength="60"
          class="w-full"
          :invalid="field.invalid"
          :aria-describedby="field.ariaDescribedby"
          :aria-invalid="field.ariaInvalid"
          @blur="check.touch('name')"
        />
      </WlField>
      <EquipmentFields v-model="values" :kind="kind" />
      <p v-if="kind.system" class="text-base text-muted">Не знаете своих цифр — оставьте средние и поправьте после пары варок.</p>
    </form>

    <template #footer>
      <div class="flex w-full justify-between gap-2">
        <WlButton v-if="kind" variant="ghost" size="lg" @click="kind = null">
          <template #icon><Icon name="i-lucide-arrow-left" class="size-5" /></template>
          Назад
        </WlButton>
        <span v-else />
        <div class="flex gap-2">
          <WlButton variant="ghost" size="lg" @click="open = false">Отмена</WlButton>
          <WlButton v-if="kind" type="submit" form="equipment-form" variant="primary" size="lg" :loading="pending">
            <template #icon><Icon name="i-lucide-check" class="size-5" /></template>
            Добавить
          </WlButton>
        </div>
      </div>
    </template>
  </WlDialog>
</template>
