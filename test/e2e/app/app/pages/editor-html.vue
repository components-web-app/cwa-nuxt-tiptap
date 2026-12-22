<template>
  <p id="ready">
    ready
  </p>
</template>

<script setup lang="ts">
import { Editor } from '@tiptap/core'
import siteConfigs from '#build/cwa-tiptap-config'
import { mergeConfigs } from '../../../../../src/runtime/tiptap/config'
import { parseOptions, textExtensions } from '../../../../../src/runtime/tiptap/extensions'

const site = mergeConfigs(siteConfigs)
onMounted(() => {
  Object.assign(window, {
    editorHtml: (all: string[]) => all.map((html) => {
      const editor = new Editor({ content: html, parseOptions, extensions: [...textExtensions(false), ...site.extensions] })
      const stored = editor.isEmpty ? null : site.toStoredHtml(editor.getHTML())
      editor.destroy()
      return stored
    }),
  })
})
</script>
