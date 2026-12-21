<template>
  <div>
    <EditorContent :editor="editor" />
    <p id="status">
      {{ status }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { Editor, EditorContent } from '@tiptap/vue-3'
import { Collaboration } from '@tiptap/extension-collaboration'
import { HocuspocusProvider } from '@hocuspocus/provider'
import * as Y from 'yjs'
import { parseOptions, textExtensions } from '../../../src/runtime/tiptap/extensions'

const props = defineProps<{ name: string }>()
const status = ref('joining')
const document = new Y.Doc()
const provider = new HocuspocusProvider({
  url: `${location.origin.replace('http', 'ws')}/_cwa/collaboration`,
  name: props.name,
  document,
  token: 'cookie',
  onSynced: () => status.value = 'joined',
  onStateless: ({ payload }) => status.value = payload,
})
const editor = new Editor({ parseOptions, extensions: [...textExtensions(true), Collaboration.configure({ document })] })
Object.assign(window, { trial: { editor, provider, plain: (html: string) => {
  const plain = new Editor({ parseOptions, extensions: textExtensions(false), content: html })
  const out = plain.isEmpty ? null : plain.getHTML()
  plain.destroy()
  return out
} } })
onBeforeUnmount(() => {
  provider.destroy()
  editor.destroy()
})
</script>
