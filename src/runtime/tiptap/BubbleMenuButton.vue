<template>
  <button
    class="cwa-tiptap-button"
    :class="{ 'cwa-tiptap-active': editor.isActive(isActiveName, args) }"
    @click="doEditorChain"
  >
    <slot />
  </button>
</template>

<script lang="ts" setup>
import type { Editor, ChainedCommands } from '@tiptap/core'
import { computed } from 'vue'

type editorFnType = {
  call: keyof ChainedCommands
  arguments?: (object | string | number)[]
}

const props = defineProps<{
  editor: Editor
  editorFn: editorFnType
  isActiveName: string
}>()

const args = computed(() => {
  return props.editorFn.arguments || []
})

function doEditorChain() {
  // @ts-expect-error-next-line the function called could have many different requirements for arguments
  props.editor.chain().focus()[props.editorFn.call](...args.value).run()
}
</script>
