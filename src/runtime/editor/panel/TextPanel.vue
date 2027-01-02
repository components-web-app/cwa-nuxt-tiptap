<!-- The text controls in the manager bar on a touch screen: the buttons, and their Style, Link and Language views. -->
<template>
  <CwaUiManagerTab
    v-if="editor"
    :key="view"
    data-cwa-tiptap-panel
  >
    <template v-if="view === 'style'">
      <CwaUiButton
        label="Text"
        variant="ghost"
        :pressed="!style"
        @click="plain"
      />
      <CwaUiButton
        v-for="button in blocks"
        :key="button.style"
        :label="button.label"
        variant="ghost"
        :pressed="button.isOn(editor)"
        @click="pick(button)"
      />
    </template>
    <LinkView
      v-else-if="view === 'link'"
      :editor="editor"
      @done="view = 'buttons'"
    />
    <template v-else-if="view === 'language'">
      <CwaUiButton
        v-if="language"
        label="Remove language"
        variant="ghost"
        tone="danger"
        @click="setLanguage()"
      />
      <CwaUiButton
        v-for="offered in offeredLanguages(language, direction)"
        :key="offered.lang"
        :label="offered.label"
        variant="ghost"
        :pressed="offered.lang === language"
        @click="setLanguage(offered)"
      />
    </template>
    <template v-else>
      <CwaUiButton
        v-if="blocks.length"
        :label="style?.label ?? 'Text'"
        :aria-label="`${style?.label ?? 'Text'}, text style`"
        :icon="ICONS.style"
        @click="view = 'style'"
      />
      <CwaUiButton
        v-for="button in shown(MARKS, config)"
        :key="button.style"
        :label="button.label"
        :icon="ICONS[button.style as keyof typeof ICONS]"
        icon-only
        variant="ghost"
        :pressed="button.isOn(editor)"
        @click="press(editor, button)"
      />
      <CwaUiButton
        v-if="shows('link', config)"
        label="Link"
        :icon="ICONS.link"
        icon-only
        variant="ghost"
        :pressed="editor.isActive('link')"
        :disabled="!canMark('link')"
        disabled-reason="Select some text first"
        @click="view = 'link'"
      />
      <CwaUiButton
        v-if="shows('language', config)"
        label="Language"
        :icon="ICONS.language"
        icon-only
        variant="ghost"
        :pressed="editor.isActive('language')"
        :disabled="!canMark('language')"
        disabled-reason="Select some text first"
        @click="view = 'language'"
      />
    </template>
  </CwaUiManagerTab>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import type { Editor } from '@tiptap/vue-3'
import { BLOCKS, MARKS, press, shown, shows } from '../buttons'
import type { EditorButtons, FormatButton } from '../buttons'
import { offeredLanguages } from './languages'
import { ICONS } from './panel-icons'
import LinkView from './LinkView.vue'
import { useCwaManagerPanelView } from '#imports'
import { CwaUiButton, CwaUiManagerTab } from '#components'

const props = defineProps<{ editor?: Editor, config?: EditorButtons }>()
const view = ref<'buttons' | 'style' | 'link' | 'language'>('buttons')
const blocks = computed(() => shown(BLOCKS, props.config))
const style = computed(() => blocks.value.find(button => props.editor && button.isOn(props.editor)))
const language = computed<string | null>(() => props.editor?.getAttributes('language').lang ?? null)
const direction = computed<string | null>(() => props.editor?.getAttributes('language').dir ?? null)

for (const [name, title] of [['style', 'Text style'], ['link', 'Link'], ['language', 'Language']] as const) {
  useCwaManagerPanelView(computed({
    get: () => view.value === name,
    set: on => view.value = on ? name : 'buttons',
  }), title)
}

watch(view, now => now === 'buttons' && props.editor?.view.focus())

function canMark(name: 'link' | 'language') {
  return !props.editor!.state.selection.empty || props.editor!.isActive(name)
}

function pick(button: FormatButton) {
  press(props.editor!, button)
  view.value = 'buttons'
}

function plain() {
  props.editor!.chain().focus().clearNodes().run()
  view.value = 'buttons'
}

function setLanguage(chosen?: { lang: string, dir: string | null }) {
  const chain = props.editor!.chain().focus().extendMarkRange('language')
  ;(chosen ? chain.setLanguage({ lang: chosen.lang, dir: chosen.dir }) : chain.unsetLanguage()).run()
  view.value = 'buttons'
}
</script>
