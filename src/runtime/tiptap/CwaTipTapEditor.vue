<template>
  <CwaUiFieldPresence
    v-if="editor"
    :model="model"
    v-bind="focusListeners"
  >
    <div
      v-if="!noMenu && !touch"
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
      class="cwa-tiptap-conflict"
      role="group"
      :aria-label="conflictText"
    >
      <p class="cwa-tiptap-conflict-text">
        {{ conflictText }}
      </p>
      <button
        v-if="!conflict.copyOnly"
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="keepMine"
      >
        Keep mine
      </button>
      <button
        v-if="!conflict.copyOnly"
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="useTheirs"
      >
        Use theirs
      </button>
      <button
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="copyConflict"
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
      v-else-if="ended"
      class="cwa-tiptap-held"
      role="status"
    >
      {{ ENDED_MESSAGE }}
      <button
        v-if="reload"
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="reloadPage"
      >
        Reload
      </button>
    </p>
    <p
      v-else-if="unreachable"
      class="cwa-tiptap-held"
      role="status"
    >
      {{ UNREACHABLE_MESSAGE }}
      <button
        type="button"
        class="cwa-tiptap-conflict-button"
        @click="reloadPage"
      >
        Reload
      </button>
    </p>
    <p
      v-else-if="lockShown"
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
      v-if="ladder !== 'none'"
      class="cwa-tiptap-waiting"
      role="status"
    >
      <span
        class="cwa-tiptap-loader"
        aria-label="Loading"
      />
      {{ ladder === 'waiting' ? WAITING_TEXT : '' }}
    </p>
  </CwaUiFieldPresence>
</template>

<script lang="ts" setup>
// A field's rich-text editor: builds the TipTap editor, alone or on the room it co-edits, with its menus, popovers and the co-editing messages.
import { Placeholder } from '@tiptap/extensions'
import { Collaboration } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import {
  Editor,
  EditorContent,
} from '@tiptap/vue-3'
import { getSchema } from '@tiptap/core'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import type * as Y from 'yjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { BLOCKS, SELECTION_MENU, STYLES, press, shown, shows } from './buttons'
import type { EditorButtons } from './buttons'
import { applyRemoteContent } from './remote-content'
import { mergeConfigs } from './config'
import { parseOptions, textExtensions } from './extensions'
import { focusEnd } from './focus-end'
import { holdKeys } from './held-keys'
import { inputLock, showLock } from './input-lock'
import { useMarkPopover } from './mark-popover'
import { besideClicked, caretIn, focusTaken } from './focus-keep'
import type { Caret } from './focus-keep'
import { absoluteCaret, relativeCaret } from './mapped-caret'
import type { RelativeCaret } from './mapped-caret'
import { useTouchPanel } from './touch-panel'
import { useSharedTarget } from '../co-editing/shared-target'
import { closeTabSocket } from '../co-editing/socket'
import { serverSavesFor } from '../co-editing/server-saves'
import { conflictMessage, ENDED_MESSAGE, UNREACHABLE_MESSAGE, useConnection } from '../co-editing/connection'
import type { Shared } from '../co-editing/connection'
import { WAITING_TEXT } from '../co-editing/ladder'
import { encodeMessage } from '../co-editing/protocol'
import { caretFor, relabel } from './caret'
import siteConfigs from '#build/cwa-tiptap-config'
import { useCwa, useCwaEvents, useCwaFieldSaver, useCwaInlineEditor, useCwaRealtime, useRuntimeConfig } from '#imports'
import { CwaUiFieldPresence, CwaUiLanguagePopover, CwaUiLinkPopover, CwaUiRemoteChangeConflict } from '#components'
import type { HtmlEditorProps } from '../html-field/html-editor'

type CwaResource = NonNullable<Parameters<ReturnType<typeof useCwaFieldSaver>['saved']>[0]>
type Publishable = { publishable?: { published?: boolean } }

const HELD = 'Locked while a change elsewhere runs… What you type goes in once it is done.'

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

const site = mergeConfigs(siteConfigs)
const textSchema = getSchema([...textExtensions(true), ...site.extensions])

const { model: html, remoteChange, focusListeners, readOnly } = props.model
const $cwa = useCwa()
const baseURL = useRuntimeConfig().app.baseURL
const { peers } = useCwaRealtime(() => props.iri)

const editor = shallowRef<Editor>()
// The menus register their plugin on mount only, so their wrapper remounts on each new editor (#222).
const editorKey = ref(0)
const signedOut = ref(false)
let bound = false
const builtOn = shallowRef<Shared['doc']>()

const { alone, name } = useSharedTarget({
  iri: () => props.iri,
  field: () => props.field,
  resources: $cwa.resources,
})
const me = computed(() => ({ userId: $cwa.auth?.user?.['@id'] as string | undefined, color: '#a8a29e' }))
const carets = caretFor({ ownUserId: () => me.value.userId, peer: userId => peers.value.find(peer => peer.user.id === userId) })
const saves = serverSavesFor({
  iri: () => props.iri,
  saver: () => saver,
  provider: () => (shared.value ?? answering.value)?.provider,
  stored: iri => $cwa.resources.getResource(iri).value?.data as CwaResource | undefined,
  store: resource => $cwa.resourcesManager.storeResource({ resource }),
  reopen: () => retry<CwaResource>(),
})
const connection = useConnection({
  name: () => name.value,
  baseURL,
  saver: () => saver,
  saves,
  holdKeys: () => holdKeys(() => !focusTaken(editorElement())),
  focused: () => !!editor.value?.view.hasFocus(),
  build,
  textOf,
  handoff,
})
const { shared, answering, refused, lock, conflict, keeping, notice, ended, reload, unreachable, ladder, holding: heldText, connect, follow, disconnect, retry, keepMine, useTheirs, copy: copyConflict } = connection
const disabled = computed(() => props.disabled || readOnly.value || signedOut.value || refused.value)
function heldSavedTo() {
  const to = saves.savedTo.value
  return to && $cwa.resources.getResource(to).value?.data ? to : undefined
}
const savesTo = computed(() => shared.value || answering.value || ((refused.value || saves.failing.value) && !alone.value) ? heldSavedTo() ?? connection.savesTo.value ?? props.iri : undefined)
const saver = useCwaFieldSaver(savesTo, props.field, { flush: () => connection.flushing(saves.flush), label: props.label ?? 'Content' })
const conflictText = computed(() => conflictMessage(conflict.value?.notice))
const lockShown = computed(() => !!lock.value && !lock.value.typist)
watch(name, () => saves.savedTo.value = undefined)
watch(() => [lock.value, conflict.value, keeping.value, ended.value, shared.value, refused.value, unreachable.value], () => editor.value && showLock(editor.value), { flush: 'sync' })

let keptKeys: ReturnType<typeof holdKeys> | undefined
let releasedKeys: ReturnType<typeof holdKeys> | undefined
let keysForCreated: ReturnType<typeof holdKeys> | undefined
let creating = false
const retired = new WeakSet<Editor>()
const untouched = new WeakMap<object, { caret: Caret, mapped: RelativeCaret, placed?: { from: number, to: number } }>()
watch(() => !!lock.value || !!keeping.value || moving(), (holding) => {
  const kept = keptKeys
  const mounted = () => editor.value?.isDestroyed === false ? editor.value : undefined
  keptKeys = holding ? holdKeys(() => !!mounted()?.view.hasFocus(), { limitMs: undefined, throughShortcuts: true }) : undefined
  releasedKeys = holding ? undefined : kept
  holding || nextTick(() => {
    if (releasedKeys !== kept) {
      return
    }
    releasedKeys = undefined
    const current = mounted()
    if (current && creating) {
      keysForCreated = kept
    }
    else if (current && !locked()) {
      kept?.typeInto(current.view)
    }
    else {
      kept?.stop()
    }
  })
}, { flush: 'sync' })

function textOf(doc: Y.Doc) {
  const node = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment('default'), textSchema)
  return node.textBetween(0, node.content.size, '\n\n')
}

function handoff(iri: string) {
  const data = $cwa.resources.getResource(iri).value?.data as CwaResource | undefined
  const live = (data?._metadata as Publishable | undefined)?.publishable?.published === true && !data?.publishedResource
  return live && $cwa.admin?.resourceStackManager?.forcePublishedVersion?.value === undefined && !$cwa.resources.findDraftComponentIri?.(iri)?.value
}

function reloadPage() {
  location.reload()
}

function editable(with_: boolean) {
  return !disabled.value && (with_ || alone.value)
}

function moving() {
  const away = !!shared.value && builtOn.value !== shared.value.doc
  return away && bound
}

function locked() {
  return shownLocked() || !!lock.value || !!keeping.value || moving()
}

function shownLocked() {
  return lockShown.value || !!conflict.value || !!keeping.value || (bound && !!ended.value) || unreachable.value
}

function editorExtensions(with_: Shared | undefined, replaced: () => boolean) {
  return [
    ...textExtensions(!!with_, [Placeholder.configure({
      placeholder: 'Write something …',
      emptyEditorClass: 'is-editor-empty',
    })]),
    ...(with_
      ? [
          Collaboration.configure({ document: with_.doc }),
          CollaborationCaret.configure({ provider: with_.provider, user: me.value, render: carets.render, selectionRender: carets.selectionRender }),
        ]
      : []),
    ...site.extensions,
    inputLock(() => replaced() || locked(), shownLocked),
  ]
}

function build(with_?: Shared, wantsFocus = false, pressed?: ReturnType<typeof holdKeys>) {
  const previous = editor.value
  const focus = (wantsFocus || (previous?.isDestroyed === false && previous.view.hasFocus())) && !focusTaken(editorElement()) && !besideClicked(editorElement())
  const kept = previous && carried(previous)
  const caret = focus ? kept?.caret ?? caretIn(previous) : undefined
  const before = builtOn.value
  const selected = kept?.caret ?? (previous?.isDestroyed === false ? { from: previous.state.selection.from, to: previous.state.selection.to } : undefined)
  const mapped = kept ? kept.mapped : with_ && before && before !== with_.doc ? relativeCaret(previous, caret ?? selected) : undefined
  let rendered = !with_
  const isEditable = editable(!!with_)
  bound = !!with_
  creating = true
  builtOn.value = with_?.doc
  let made: Editor | undefined
  const replaced = () => !!made && retired.has(made)
  editor.value = made = new Editor({
    ...(with_ ? {} : { content: html.value }),
    parseOptions,
    editorProps: {
      attributes: {
        role: isEditable ? 'textbox' : 'presentation',
        class: props.editorClasses || '',
      },
    },
    extensions: editorExtensions(with_, replaced),
    onCreate: ({ editor: created }) => {
      rendered = true
      creating = false
      focus && !created.view.hasFocus() && takeFocus(created, absoluteCaret(created, mapped) ?? caret)
      placed(created)
      const typed = keysForCreated
      keysForCreated = undefined
      typed?.typeInto(created.view)
      created.view.hasFocus() && pressed?.typeInto(created.view)
      pressed?.stop()
    },
    onDestroy: () => pressed?.stop(),
    onUpdate: ({ editor: changed }) => {
      if (with_ || !changed.isEditable || !(rendered || changed.view.hasFocus())) {
        return
      }
      html.value = changed.isEmpty ? null : site.toStoredHtml(changed.getHTML())
    },
    editable: isEditable,
  })
  with_ && untouched.set(made, { caret: caret ?? selected, mapped })
  editorKey.value++
  previous?.isDestroyed === false && before !== with_?.doc && retired.add(previous)
  previous && nextTick(() => nextTick(() => {
    previous.destroy()
    if (made && editor.value === made && !made.isDestroyed) {
      const at = absoluteCaret(made, mapped)
      focus ? takeFocus(made, at ?? caret) : at && made.commands.setTextSelection(at)
      placed(made)
    }
  }))
}

function placed(made: Pick<Editor, 'state'>) {
  const entry = untouched.get(made)
  entry && (entry.placed = { from: made.state.selection.from, to: made.state.selection.to })
}

function carried(previous: Editor) {
  const entry = untouched.get(previous)
  return entry?.placed && !previous.isDestroyed && entry.placed.from === previous.state.selection.from && entry.placed.to === previous.state.selection.to ? entry : undefined
}

function takeFocus(made: Pick<Editor, 'isDestroyed' | 'view' | 'commands' | 'state'>, caret: Caret) {
  if (made.isDestroyed || focusTaken(made.view.dom)) {
    return
  }
  made.commands.setTextSelection(caret ?? made.state.selection)
  made.view.focus()
}

function editorElement() {
  try {
    return editor.value?.view.dom
  }
  catch {
    return undefined
  }
}

const { touch, open: openPanel } = useTouchPanel(editor, {
  text: editorElement,
  enabled: () => !props.noMenu && STYLES.some(style => shows(style, props.config)),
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
  build()
  disabled.value || alone.value || connect(false)
})

const events = useCwaEvents()
events.on('cwa:auth:signed-out', () => {
  signedOut.value = true
  closeTabSocket()
})
events.on('cwa:auth:signed-in', () => {
  signedOut.value = false
  refused.value = false
})

onBeforeUnmount(() => {
  keptKeys?.stop()
  keptKeys = undefined
  keysForCreated?.stop()
  keysForCreated = undefined
  disconnect({ leaving: true })
  editor.value?.destroy()
})

watch(html, (value) => {
  const current = editor.value
  current && !bound && applyRemoteContent(current, value)
})

function storedHtml(): string | null | undefined {
  return $cwa.resources.getResource(props.iri).value?.data?.[props.field]
}

watch(() => [props.iri, storedHtml()] as const, () => shared.value?.provider.sendStateless(encodeMessage('fromWindow', { type: 'refresh' })))

watch(me, user => editor.value?.commands.updateUser?.(user))
watch(peers, () => editor.value && relabel(editor.value.view.dom, carets))

watch([disabled, alone, name, readOnly], ([isDisabled, isAlone, text], [wasDisabled, wasAlone, before, wasViewing]) => {
  if (isDisabled === wasDisabled && isAlone === wasAlone && (text === before || text === heldText.value)) {
    return
  }
  if (isDisabled === wasDisabled && isAlone === wasAlone && !isDisabled && !isAlone) {
    follow()
    return
  }
  const focus = !!wasDisabled && !isDisabled && !wasViewing
  disconnect()
  if (isDisabled || isAlone) {
    build(undefined, focus)
    return
  }
  wasDisabled || build()
  connect(focus)
})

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
