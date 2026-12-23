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
    <CwaUiRemoteChangeConflict
      v-if="shownChange"
      :change="shownChange"
      class="cwa-tiptap-conflict"
    />
    <p
      v-else-if="holdReason"
      class="cwa-tiptap-held"
      role="status"
    >
      {{ heldNotice }}
    </p>
    <p
      v-else-if="(waiting && shared) || takenOut"
      class="cwa-tiptap-waiting"
      role="status"
    >
      {{ [waiting && shared ? 'Waiting for someone to choose which text to keep…' : '', takenOut ? 'Your last change was taken out while the text was locked.' : ''].filter(Boolean).join(' ') }}
    </p>
  </CwaUiFieldPresence>
</template>

<script lang="ts" setup>
// A field's rich-text editor: builds the TipTap editor, alone or on the shared text it co-edits, with its menus and popovers.
import { Placeholder } from '@tiptap/extensions'
import { Collaboration } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import {
  Editor,
  EditorContent,
} from '@tiptap/vue-3'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { Ref } from 'vue'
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
import { useTouchPanel } from './touch-panel'
import { useSharedTarget } from '../co-editing/shared-target'
import { closeTabSocket } from '../co-editing/socket'
import { writerFor } from '../co-editing/writer'
import { serverSavesFor } from '../co-editing/server-saves'
import { useConnection } from '../co-editing/connection'
import { useBehind } from '../co-editing/behind'
import type { Shared } from '../co-editing/connection'
import { HOLD_REASONS } from '../co-editing/records'
import type { HoldReason } from '../co-editing/records'
import { caretFor, relabel } from './caret'
import siteConfigs from '#build/cwa-tiptap-config'
import { useCwa, useCwaFieldSaver, useCwaInlineEditor, useCwaRealtime, useNuxtApp, useRuntimeConfig } from '#imports'
import { CwaUiFieldPresence, CwaUiLanguagePopover, CwaUiLinkPopover, CwaUiRemoteChangeConflict } from '#components'
import type { HtmlEditorProps } from '../html-field/html-editor'

type CwaResource = NonNullable<Parameters<ReturnType<typeof useCwaFieldSaver>['saved']>[0]>

const HELD: Record<HoldReason, string> = { publishing: 'Publishing…', deleting: 'Deleting…', adding: 'Adding…' }
const KEPT = 'What you type goes in once it is done.'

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

const { model: html, remoteChange, focusListeners, readOnly } = props.model
const $cwa = useCwa()
const baseURL = useRuntimeConfig().app.baseURL
const { peers } = useCwaRealtime(() => props.iri)

const editor = shallowRef<Editor>()
// The menus register their plugin on mount only, so their wrapper remounts on each new editor (#222).
const editorKey = ref(0)
const signedOut = ref(false)
let bound = false

const { publishedIri, alone, name } = useSharedTarget({
  iri: () => props.iri,
  field: () => props.field,
  forcedLive: () => $cwa.admin?.resourceStackManager.forcePublishedVersion?.value === true,
  resources: $cwa.resources,
})
const me = computed(() => ({ userId: $cwa.auth?.user?.['@id'] as string | undefined, color: '#a8a29e' }))
const carets = caretFor({ ownUserId: () => me.value.userId, peer: userId => peers.value.find(peer => peer.user.id === userId) })
const writer = writerFor({
  metadataOf: iri => ($cwa.resources.getResource(iri).value?.data as CwaResource | undefined)?._metadata,
  iri: () => props.iri,
  liveIri: () => publishedIri(props.iri),
  peers: () => peers.value,
  ownUserId: () => me.value.userId,
})
const saves = serverSavesFor({
  iri: () => props.iri,
  saver: () => saver,
  provider: () => (shared.value ?? answering.value)?.provider,
  stored: iri => $cwa.resources.getResource(iri).value?.data as CwaResource | undefined,
  store: resource => $cwa.resourcesManager.storeResource({ resource }),
  draftOf: iri => $cwa.resources.findDraftComponentIri(iri).value,
  reopen: () => retry<CwaResource>(),
})
const { shared, answering, refused, waiting, held, takenOut, records, connect, disconnect, retry } = useConnection({
  name: () => name.value,
  baseURL,
  saver: () => saver,
  saves,
  writer,
  holdKeys: () => holdKeys(() => !focusTaken(editorElement())),
  bound: () => bound,
  build: bindTo,
})
const disabled = computed(() => props.disabled || readOnly.value || signedOut.value || refused.value)
function heldSavedTo() {
  const to = saves.savedTo.value
  return to && $cwa.resources.getResource(to).value?.data ? to : undefined
}
const savesTo = computed(() => shared.value || answering.value || ((refused.value || saves.failing.value) && !alone.value) ? heldSavedTo() ?? props.iri : undefined)
const saver = useCwaFieldSaver(savesTo, props.field, { flush: saves.flush, label: props.label ?? 'Content' })
const behind = useBehind({
  draft: () => shared.value ? records.value?.draft : undefined,
  published: () => publishedIri(props.iri),
  draftOf: () => $cwa.resources.findDraftComponentIri(publishedIri(props.iri)).value,
  pageHtml: () => html.value,
  holds: iri => !!$cwa.resources.getResource(iri).value?.data,
  holdsCurrent: () => !!$cwa.resources.getResource(props.iri).value?.data,
  saving: saves.saving,
  refresh: () => shared.value?.provider.sendStateless('refresh'),
  failed: (message, retry) => saver.failed(message, retry),
  recovered: () => saver.saved(),
})
let pressedBehind = false
let behindFromEnd: number | undefined
function notePress(event: PointerEvent) {
  pressedBehind = behind.value && !!editorElement()?.contains(event.target as Node)
}
watch(behind, (on) => {
  const current = shared.value
  if (on && bound && !editor.value?.isFocused) {
    build()
  }
  else if (on && bound && editor.value) {
    behindFromEnd = editor.value.state.doc.content.size - editor.value.state.selection.head
  }
  else if (!on && current && !bound && current.provider.synced) {
    const pressed = releasedKeys
    releasedKeys = undefined
    build(current, pressedBehind || !!editor.value?.view.hasFocus(), pressed)
  }
  pressedBehind = false
})
const shownChange = computed(() => saver.remoteChange.value ?? remoteChange.value)
type MaybeBusy = { busy?: Readonly<Ref<false | string>> }
const busy = computed(() => (saver as MaybeBusy).busy?.value || (props.model as MaybeBusy).busy?.value || false)
const known = (reason: string | false | undefined): reason is HoldReason => HOLD_REASONS.includes(reason as HoldReason)
const holdReason = computed(() => busy.value || held.value)
const heldNotice = computed(() => {
  const reason = holdReason.value
  return !known(reason) ? 'Locked while a change elsewhere runs…' : reason === 'deleting' ? HELD[reason] : `${HELD[reason]} ${KEPT}`
})
watch(name, () => saves.savedTo.value = undefined)
watch(() => !!saver.remoteChange.value, () => (bound || alone.value) && !disabled.value && editor.value?.setEditable(editable(bound)))
watch(() => [waiting.value, holdReason.value, behind.value], () => editor.value && showLock(editor.value))

let keptKeys: ReturnType<typeof holdKeys> | undefined
let releasedKeys: ReturnType<typeof holdKeys> | undefined
watch(() => !!holdReason.value || behind.value, (holding) => {
  const kept = keptKeys
  const mounted = () => editor.value?.isDestroyed === false ? editor.value : undefined
  keptKeys = holding ? holdKeys(() => !!mounted()?.view.hasFocus() || (behind.value && pressedBehind && !focusTaken(editorElement())), { limitMs: undefined, throughShortcuts: true }) : undefined
  releasedKeys = holding ? undefined : kept
  holding || nextTick(() => {
    if (releasedKeys !== kept) {
      return
    }
    releasedKeys = undefined
    const current = mounted()
    const fromEnd = behindFromEnd
    behindFromEnd = undefined
    current && fromEnd !== undefined && current.commands.setTextSelection(Math.max(1, current.state.doc.content.size - fromEnd))
    current && !locked() ? kept?.typeInto(current.view) : kept?.stop()
  })
}, { flush: 'sync' })

let holdingOn: Shared['provider'] | undefined
watch(busy, (reason) => {
  const provider = (shared.value ?? answering.value)?.provider
  if (known(reason)) {
    holdingOn = provider
    provider?.sendStateless(JSON.stringify({ hold: reason }))
    return
  }
  releaseHold()
}, { flush: 'sync' })

function releaseHold() {
  holdingOn?.sendStateless(JSON.stringify({ hold: false }))
  holdingOn = undefined
}

function editable(with_: boolean) {
  return !disabled.value && (with_ || alone.value) && !(with_ && saver.remoteChange.value)
}

function locked() {
  return !!holdReason.value || (bound && (waiting.value || behind.value))
}

function storedHtml(): string | null | undefined {
  return $cwa.resources.getResource(props.iri).value?.data?.[props.field]
}

function editorExtensions(with_?: Shared) {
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
    inputLock(locked),
  ]
}

function bindTo(with_: Shared, focus: boolean, pressed: ReturnType<typeof holdKeys> | undefined) {
  if (behind.value) {
    pressed?.stop()
    return
  }
  build(with_, focus, pressed)
}

function build(with_?: Shared, wantsFocus = false, pressed?: ReturnType<typeof holdKeys>) {
  const previous = editor.value
  const focus = wantsFocus && !focusTaken(editorElement()) && !besideClicked(editorElement())
  const caret = focus ? caretIn(previous) : undefined
  let rendered = !with_
  const isEditable = editable(!!with_)
  bound = !!with_
  editor.value = new Editor({
    ...(with_ ? {} : { content: html.value }),
    parseOptions,
    editorProps: {
      attributes: {
        role: isEditable ? 'textbox' : 'presentation',
        class: props.editorClasses || '',
      },
    },
    extensions: editorExtensions(with_),
    onCreate: ({ editor: created }) => {
      rendered = true
      if (focus && !focusTaken(editorElement())) {
        created.commands.setTextSelection(caret ?? created.state.selection)
        created.view.focus()
      }
      created.view.hasFocus() && pressed?.typeInto(created.view)
      pressed?.stop()
    },
    onUpdate: ({ editor: changed }) => {
      if (with_ || !changed.isEditable || !(rendered || changed.view.hasFocus())) {
        return
      }
      html.value = changed.isEmpty ? null : site.toStoredHtml(changed.getHTML())
    },
    editable: isEditable,
  })
  editorKey.value++
  previous && nextTick(() => previous.destroy())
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
  document.addEventListener('pointerdown', notePress, true)
  build()
  disabled.value || alone.value || connect(false)
})

const stopHooks = [
  useNuxtApp().hook('cwa:auth:signed-out', () => {
    signedOut.value = true
    closeTabSocket()
  }),
  useNuxtApp().hook('cwa:auth:signed-in', () => {
    signedOut.value = false
    refused.value = false
  }),
]

onBeforeUnmount(() => {
  keptKeys?.stop()
  keptKeys = undefined
  document.removeEventListener('pointerdown', notePress, true)
  stopHooks.forEach(stop => stop())
  releaseHold()
  disconnect()
  editor.value?.destroy()
})

watch(html, (value) => {
  const current = editor.value
  current && !bound && applyRemoteContent(current, value)
})

function namesDraftGone() {
  const draft = shared.value && records.value?.draft
  return !!draft && !$cwa.resources.getResource(draft.iri).value?.data
}

watch(() => [props.iri, storedHtml()] as const, ([iri], [before]) => (iri === before || namesDraftGone()) && shared.value?.provider.sendStateless('refresh'))

watch(me, user => editor.value?.commands.updateUser?.(user))
watch(peers, () => editor.value && relabel(editor.value.view.dom, carets))

watch([disabled, alone, name, readOnly], ([isDisabled, isAlone, text], [wasDisabled, wasAlone, before, wasViewing]) => {
  if (isDisabled === wasDisabled && isAlone === wasAlone && text === before) {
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
.cwa-tiptap-held,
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
