<template>
  <CwaUiFieldPresence
    v-if="editor"
    :model="model"
    v-bind="focusListeners"
  >
    <div
      v-if="!noMenu && !touch && !joining"
      :key="editorKey"
      class="cwa-tiptap-menus"
    >
      <bubble-menu
        class="cwa-tiptap-menu"
        style="z-index: 760"
        :append-to="appendToBody"
        :options="{ strategy: 'fixed' }"
        :editor="editor"
        :update-delay="0"
        @mousedown.prevent
        @contextmenu.stop
      >
        <button
          v-for="button in shown(SELECTION_MENU, config)"
          :key="button.style"
          class="cwa-tiptap-button"
          :class="{ 'cwa-tiptap-active': button.isOn(editor) }"
          :aria-pressed="button.isOn(editor) ? 'true' : 'false'"
          @click="press(editor, button)"
        >
          {{ button.label }}
        </button>
        <button
          v-if="shows('link', config)"
          class="cwa-tiptap-button"
          :class="{ 'cwa-tiptap-active': editor.isActive('link') }"
          aria-haspopup="dialog"
          :aria-expanded="linkOpen ? 'true' : 'false'"
          @click="showLinkManager"
        >
          Link
        </button>
        <button
          v-if="shows('language', config)"
          class="cwa-tiptap-button"
          :class="{ 'cwa-tiptap-active': editor.isActive('language') }"
          aria-haspopup="dialog"
          :aria-expanded="languageOpen ? 'true' : 'false'"
          @click="showLanguageManager"
        >
          Language
        </button>
      </bubble-menu>

      <floating-menu
        v-if="shown(BLOCKS, config).length"
        class="cwa-tiptap-menu cwa-tiptap-menu-empty-line"
        style="z-index: 760"
        :append-to="appendToBody"
        :options="{ strategy: 'fixed' }"
        :editor="editor"
        :update-delay="0"
        @mousedown.prevent
        @contextmenu.stop
      >
        <button
          v-for="button in shown(BLOCKS, config)"
          :key="button.style"
          class="cwa-tiptap-button"
          :class="{ 'cwa-tiptap-active': button.isOn(editor) }"
          :aria-pressed="button.isOn(editor) ? 'true' : 'false'"
          @click="press(editor, button)"
        >
          {{ button.label }}
        </button>
      </floating-menu>
    </div>
    <editor-content
      ref="content"
      :editor="editor"
      data-cwa-edit-on-click
      @focusin="openPanel"
      @click="openPanel"
    />
    <CwaUiLinkPopover
      v-if="linkAt"
      v-model:open="linkOpen"
      :at="linkAt"
      :href="linkShown.href"
      :new-tab="linkShown.newTab"
      @apply="applyLink"
      @remove="removeLink"
    />
    <CwaUiLanguagePopover
      v-if="languageAt"
      v-model:open="languageOpen"
      :at="languageAt"
      :lang="languageShown.lang"
      :dir="languageShown.dir"
      @apply="applyLanguage"
      @remove="removeLanguage"
    />
    <div
      v-if="conflict"
      ref="conflictBox"
      class="cwa-tiptap-conflict"
      role="group"
      tabindex="-1"
      :aria-label="conflictText"
    >
      <p class="cwa-tiptap-conflict-text">
        {{ conflictText }}
      </p>
      <button
        v-if="!conflict.copyOnly && !conflict.keepless"
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="session.keepMine()"
      >
        Keep mine
      </button>
      <button
        v-if="!conflict.copyOnly"
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="session.useTheirs()"
      >
        Use theirs
      </button>
      <button
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="session.copy()"
      >
        Copy
      </button>
    </div>
    <CwaUiRemoteChangeConflict
      v-else-if="remoteChange"
      :change="remoteChange"
      class="cwa-tiptap-conflict"
    />
    <p
      v-else-if="refused"
      class="cwa-tiptap-held"
      role="status"
    >
      {{ REFUSED_MESSAGE }}
    </p>
    <p
      v-else-if="gone"
      class="cwa-tiptap-held"
      role="status"
    >
      {{ notice ?? GONE }}
    </p>
    <p
      v-else-if="unreachable"
      class="cwa-tiptap-held"
      role="status"
    >
      {{ UNREACHABLE }}
      <button
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="reloadPage"
      >
        Reload
      </button>
    </p>
    <p
      v-else-if="locked || awaiting || keeping"
      class="cwa-tiptap-held"
      role="status"
    >
      {{ HELD }}
    </p>
    <p
      v-else-if="notice"
      class="cwa-tiptap-notice"
      role="status"
    >
      {{ notice }}
    </p>
    <p
      v-if="ladder"
      class="cwa-tiptap-waiting"
      role="status"
    >
      <span
        class="cwa-tiptap-loader"
        aria-label="Loading"
      />
      {{ ladder === 'waiting' ? WAITING : '' }}
    </p>
  </CwaUiFieldPresence>
</template>

<script lang="ts" setup>
// A field's rich-text editor: its menus, popovers, touch panel and co-editing messages, wired to the editor it builds and the text it co-edits.
import { EditorContent } from '@tiptap/vue-3'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { BLOCKS, SELECTION_MENU, STYLES, press, shown, shows } from './buttons'
import type { EditorButtons } from './buttons'
import { mergeConfigs } from './config'
import { focusEnd } from './focus-end'
import { useMarkPopover } from './mark-popover'
import { GONE, HELD, UNREACHABLE, WAITING, conflictMessage } from './messages'
import { REFUSED_MESSAGE } from '../co-editing/text-session'
import { useTouchPanel } from './touch-panel'
import { useCoEditing } from './use-co-editing'
import { useEditorBuild } from './use-editor'
import { caretFor, relabel } from './caret'
import siteConfigs from '#build/cwa-tiptap-config'
import { useCwa, useCwaInlineEditor, useCwaRealtime } from '#imports'
import { CwaUiFieldPresence, CwaUiLanguagePopover, CwaUiLinkPopover, CwaUiRemoteChangeConflict } from '#components'
import type { HtmlEditorProps } from '../html-field/html-editor'

const props = defineProps<HtmlEditorProps & {
  label?: string
  // Every button but orderedList and blockquote shows by default. Set a style to `false` to hide its button, or
  // `true` to show an opt-in one, for example `:config="{ h1: false, orderedList: true }"`. The floating menu
  // (shown on an empty line) is hidden when none of its buttons (h1, h2, the lists, blockquote) shows.
  config?: EditorButtons
  // Hides both menus and the touch panel, for a plain text box such as a call to action. Keyboard shortcuts still apply.
  noMenu?: boolean
}>()
const emit = defineEmits<{ ready: [] }>()

// Render the menus at the top level so they escape the editor's stacking context and clear the CWA
// page overlay. `document` isn't available in the template expression scope, so define it here.
const appendToBody = () => document.body

const { model: html, remoteChange, focusListeners, readOnly } = props.model
const $cwa = useCwa()
const { peers } = useCwaRealtime(() => props.iri)
const me = computed(() => ({ userId: $cwa.auth?.user?.['@id'] as string | undefined, color: '#a8a29e' }))
const carets = caretFor({ ownUserId: () => me.value.userId, peer: userId => peers.value.find(peer => peer.user.id === userId) })

const built = useEditorBuild({
  html,
  site: mergeConfigs(siteConfigs),
  classes: () => props.editorClasses || '',
  editable: () => coEditing.editable.value,
  locked: () => coEditing.locked(),
  shownLocked: () => coEditing.shownLocked(),
  user: () => me.value,
  carets,
})
const { editor, editorKey, element: editorElement } = built
const coEditing = useCoEditing({ iri: () => props.iri, field: props.field, label: props.label ?? 'Content', disabled: () => !!props.disabled, readOnly: () => readOnly.value, editor: built })
const { session, disabled, joining } = coEditing
const { conflict, notice, refused, gone, unreachable, ladder, awaiting, keeping } = session
const locked = session.locked
const conflictText = computed(() => conflictMessage(conflict.value?.notice, conflict.value?.unkept))
const conflictBox = useTemplateRef<HTMLElement>('conflictBox')
const content = useTemplateRef<{ $el?: HTMLElement }>('content')

let focusedBox: HTMLElement | undefined
const unfocused = (active: Element | null) => !active || active === document.body

function focusConflict(open: unknown, was: unknown) {
  const active = document.activeElement
  if (open && !was && (unfocused(active) || !!content.value?.$el?.contains(active))) {
    focusedBox = conflictBox.value ?? undefined
    focusedBox?.focus({ preventScroll: true })
  }
  if (!open && was) {
    focusedBox && (unfocused(active) || focusedBox.contains(active)) && editor.value?.view.focus()
    focusedBox = undefined
  }
}
watch(conflict, focusConflict, { flush: 'post' })

function reloadPage() {
  location.reload()
}

const { touch, open: openPanel } = useTouchPanel(editor, {
  text: editorElement,
  enabled: () => !props.noMenu && !joining.value && STYLES.some(style => shows(style, props.config)),
  editable: () => coEditing.editable.value,
  config: () => props.config,
})

useCwaInlineEditor(props.model, editorElement, {
  enabled: () => !disabled.value,
  label: props.label ?? 'Content',
  focus: () => editor.value && focusEnd(editor.value),
})

const stopReady = watch(editor, () => {
  stopReady()
  nextTick(() => emit('ready'))
}, { flush: 'post' })

onMounted(() => {
  built.build()
  session.connect()
})

onBeforeUnmount(built.destroy)

watch(me, user => editor.value?.commands.updateUser?.(user))
watch(peers, () => editor.value && relabel(editor.value.view.dom, carets))

const { at: linkAt, open: linkOpen, attributes: linkShown, show: showLinkManager, apply: applyLink, remove: removeLink } = useMarkPopover(() => editor.value, 'link', {
  read: ({ href, target }) => ({ href: (href ?? null) as string | null, newTab: target === '_blank' }),
  set: (chain, { href, newTab }: { href: string, newTab: boolean }) => chain.setLink({ href, target: newTab ? '_blank' : null }),
  unset: chain => chain.unsetLink(),
})

const { at: languageAt, open: languageOpen, attributes: languageShown, show: showLanguageManager, apply: applyLanguage, remove: removeLanguage } = useMarkPopover(() => editor.value, 'language', {
  read: ({ lang, dir }) => ({ lang: (lang ?? null) as string | null, dir: (dir ?? null) as string | null }),
  set: (chain, { lang, dir }: { lang: string, dir?: 'ltr' | 'rtl' }) => chain.setLanguage({ lang, dir: dir ?? null }),
  unset: chain => chain.unsetLanguage(),
})

defineExpose({
  editor,
})
</script>

<style>
.ProseMirror:focus {
  outline: none;
}
.ProseMirror {
  white-space: pre-wrap !important;
}
.ProseMirror .is-editor-empty {
  color: inherit;
  opacity: 0.5;
}
.ProseMirror p.is-editor-empty:first-child::before {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
}
.cwa-tiptap-menus {
  display: contents;
}
.cwa-tiptap-menu {
  overflow: hidden;
  background: #44403c;
  color: #f5f5f4;
  font-size: 0.875rem;
  line-height: 1.25rem;
}
.cwa-tiptap-menu-empty-line {
  background: #e7e5e4;
  color: #44403c;
  font-size: 1rem;
  line-height: 1.5rem;
}
.cwa-tiptap-button {
  margin: 0;
  padding: 0.25rem 0.375rem;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.cwa-tiptap-button[aria-expanded='true'] {
  box-shadow: inset 0 -2px 0 currentColor;
}
.cwa-tiptap-active {
  background: #000;
  color: #fff;
}
.cwa-tiptap-conflict {
  margin-top: 0.5rem;
}
.cwa-tiptap-conflict-text {
  margin: 0 0 0.375rem;
  font-size: 0.875rem;
  line-height: 1.25rem;
}
.cwa-tiptap-conflict-button {
  margin: 0 0.5rem 0 0;
  padding: 0.125rem 0.5rem;
  border: 1px solid currentColor;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.875rem;
  cursor: pointer;
}
.cwa-tiptap-loader {
  display: inline-block;
  width: 0.75rem;
  height: 0.75rem;
  margin-right: 0.375rem;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 0;
  vertical-align: -0.125rem;
  animation: cwa-tiptap-spin 0.8s linear infinite;
}
@keyframes cwa-tiptap-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .cwa-tiptap-loader {
    animation: none;
  }
}
.cwa-tiptap-held,
.cwa-tiptap-notice,
.cwa-tiptap-waiting {
  margin: 0.5rem 0 0;
  padding: 0.375rem 0.625rem;
  border-left: 3px solid currentColor;
  border-radius: 0;
  background: rgb(0 0 0 / 6%);
  font-size: 0.875rem;
  line-height: 1.25rem;
}

.cwa-tiptap-caret {
  position: relative;
  margin: 0 -1px;
  border-left: 2px solid;
  pointer-events: none;
}

.cwa-tiptap-caret-label {
  position: absolute;
  bottom: 100%;
  left: -2px;
  padding: 1px 4px;
  border-radius: 0;
  font: 500 11px/1.2 sans-serif;
  white-space: nowrap;
  color: #1c1917;
  user-select: none;
}
</style>
