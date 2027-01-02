<!-- The text panel's link view: the address of the selected text's link. -->
<template>
  <CwaUiInput
    ref="field"
    v-model="address"
    label="Link address"
    label-hidden
    type="url"
    nullable
    placeholder="https://…"
    :invalid="refused && !valid ? 'Start with /, #, https://, mailto: or tel:' : undefined"
    @keydown.enter.prevent="apply"
  />
  <CwaUiButton
    label="Apply"
    variant="solid"
    @click="apply"
  />
  <CwaUiToggle
    v-model="newTab"
    label="Open in a new tab"
  />
  <CwaUiButton
    v-if="current.href"
    label="Remove link"
    variant="ghost"
    tone="danger"
    @click="remove"
  />
</template>

<script lang="ts" setup>
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import type { Editor } from '@tiptap/vue-3'
import { CwaUiButton, CwaUiInput, CwaUiToggle } from '#components'

const props = defineProps<{ editor: Editor }>()
const emit = defineEmits<{ done: [] }>()
const LINK = /^(?:\/(?!\/)|#|https?:\/\/[^\s/?#]|mailto:\S|tel:\S)\S*$/i

const current = props.editor.getAttributes('link')
const address = ref<string | null>(current.href ?? null)
const newTab = ref(current.target === '_blank')
const refused = ref(false)
const valid = computed(() => LINK.test(address.value ?? ''))
const field = useTemplateRef<ComponentPublicInstance>('field')

onMounted(() => (field.value?.$el as HTMLElement | undefined)?.querySelector('input')?.focus({ preventScroll: true }))

function apply() {
  refused.value = true
  if (valid.value) {
    props.editor.chain().focus().extendMarkRange('link').setLink({ href: address.value!, target: newTab.value ? '_blank' : null }).run()
    emit('done')
  }
}

function remove() {
  props.editor.chain().focus().extendMarkRange('link').unsetLink().run()
  emit('done')
}
</script>
