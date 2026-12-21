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
      :href="linkHref"
      :new-tab="linkNewTab"
      @apply="applyLink"
      @remove="removeLink"
    />
    <CwaUiLanguagePopover
      v-if="languageAt"
      v-model:open="languageOpen"
      :at="languageAt"
      :lang="languageLang"
      :dir="languageDir"
      @apply="applyLanguage"
      @remove="removeLanguage"
    />
    <CwaUiRemoteChangeConflict
      v-if="remoteChange"
      :change="remoteChange"
      class="cwa-tiptap-conflict"
    />
  </CwaUiFieldPresence>
</template>

<script lang="ts" setup>
import { StarterKit } from '@tiptap/starter-kit'
import { Placeholder } from '@tiptap/extensions'
import { Link } from '@tiptap/extension-link'
import { Collaboration } from '@tiptap/extension-collaboration'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import {
  Editor,
  EditorContent,
} from '@tiptap/vue-3'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import { getSchema } from '@tiptap/core'
import type { Editor as CoreEditor } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import * as Y from 'yjs'
import { BLOCKS, SELECTION_MENU, STYLES, press, shown, shows } from './buttons'
import type { EditorButtons } from './buttons'
import { applyRemoteContent, sameContent } from './remote-content'
import { mergeConfigs } from './config'
import { HeadingId } from './heading-id'
import { holdKeys } from './held-keys'
import { Language } from './language'
import { focusEnd } from './focus-end'
import { LinkWithRel } from './link-rel'
import { useTouchPanel } from './touch-panel'
import { createCursorChannel, YRemoteCursors } from './y-cursors'
import { ANSWER_MS, acquireYSession } from '../co-editing/y-session'
import { htmlEdit, yjsContent } from './y-seed'
import { createCollaborationState } from '../co-editing/y-state'
import type { YSyncData } from '../co-editing/y-sync'
import siteConfigs from '#build/cwa-tiptap-config'
import { CwaResourceTypes, useCwa, useCwaInlineEditor, useCwaRealtime } from '#imports'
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

const site = mergeConfigs(siteConfigs)
const parseOptions = { preserveWhitespace: true } as const
const SETTLE_MS = 1500
const WRITER_MS = 1000
const REJOIN_MS = 5000

const { model: html, remoteChange, focusedBy, focusListeners, state, readOnly, restored } = props.model
const $cwa = useCwa()
const event = `yjs:${props.field}`
const { send, on, peers } = useCwaRealtime<Record<string, YSyncData>>(() => props.iri)

type Shared = { doc: Y.Doc, channel: ReturnType<typeof createCursorChannel> }
type Caret = { from: number, to: number } | undefined

const editor = shallowRef<Editor>()
// The menus register their plugin on mount only, so their wrapper remounts on each new editor (#222).
const editorKey = ref(0)
const session = shallowRef<ReturnType<typeof acquireYSession>>()
const ready = ref(false)
const heard = ref(0)
const senders = new Map<string, { name: string, colour: string }>()
let cursorChannel: Shared['channel'] | undefined
let keys: ReturnType<typeof holdKeys> | undefined
let stopHearing: (() => void) | undefined
let settleTimer: ReturnType<typeof setTimeout> | undefined
let bound = false
let holding = false
let typed = false
let unsigned: { html: string | null | undefined, version: string, base: Uint8Array, timer: ReturnType<typeof setTimeout> } | undefined
let unanswered: { base: Uint8Array, timer: ReturnType<typeof setTimeout> } | undefined

let draft: { iri: string, published: string, html: string | null | undefined } | undefined

const disabled = computed(() => props.disabled || readOnly.value)
const besideDraft = computed(() => ($cwa.resources.findDraftComponentIri(props.iri).value ?? props.iri) !== props.iri)
const alone = computed(() => $cwa.resources.isNewResource(props.iri) || besideDraft.value)
const live = computed(() => peers.value.map(peer => peer.clientId))
const inField = computed(() => focusedBy.value.flatMap(peer => peer.clientIds))
const company = computed(() => heard.value >= 0 && !!session.value?.sync.peers().some(peer => live.value.includes(peer.clientId)))
const caughtUp = computed(() => company.value && !!session.value?.sync.caughtUp())
const saver = computed(() => heard.value >= 0 && (!session.value || session.value.sync.isSaver(live.value)))

on(event, ({ clientId, name, colour, data }) => {
  senders.set(clientId, { name, colour })
  session.value?.sync.receive(clientId, data)
})

function editorExtensions(shared?: Shared) {
  return [
    StarterKit.configure({
      // TipTap v3 StarterKit includes Link by default — disable it here and
      // register it explicitly below so we can apply custom configuration.
      link: false,
      trailingNode: false,
      ...(shared ? { undoRedo: false as const } : {}),
    }),
    HeadingId,
    Language,
    Placeholder.configure({
      placeholder: 'Write something …',
      emptyEditorClass: 'is-editor-empty',
    }),
    LinkWithRel.configure({
      openOnClick: false,
      defaultProtocol: 'https',
      HTMLAttributes: { target: null },
    }),
    ...(shared ? [Collaboration.configure({ document: shared.doc }), YRemoteCursors.configure({ channel: shared.channel })] : []),
    ...site.extensions,
  ]
}

const schema = getSchema(editorExtensions())
// Until 0.1.0-alpha.4 every link without a rel was read as having one, so states stored then still hold it.
const alpha4Schema = getSchema(editorExtensions().map(extension => extension.name === 'link' ? Link.configure({ HTMLAttributes: { target: null } }) : extension))

function storedHtml(iri = props.iri): string | null | undefined {
  return $cwa.resources.getResource(iri).value?.data?.[props.field]
}

function metadata() {
  return $cwa.resources.getResource(props.iri).value?.data?._metadata
}

function version() {
  const number = metadata()?.version
  return number === undefined ? undefined : `${props.iri}@${number}`
}

function draftDeleted() {
  return !!draft && !$cwa.resources.getResource(draft.iri).value && (storedHtml(draft.published) ?? null) !== (draft.html ?? null)
}

function save(current: CoreEditor) {
  const value = current.isEmpty ? null : site.toStoredHtml(current.getHTML())
  session.value?.saves.add({ html: value, doc: Y.encodeStateAsUpdate(session.value.doc) })
  html.value = value
}

function isLocal(transaction: Transaction) {
  const sync = transaction.getMeta(ySyncPluginKey)
  return !sync?.isChangeOrigin || !!sync.isUndoRedoOperation
}

function settle() {
  const current = editor.value
  if (!ready.value || holding || unsigned || !saver.value || !current) {
    return
  }
  sameContent(current, html.value) || save(current)
  session.value?.state.save(storedHtml())
}

function settleSoon() {
  clearTimeout(settleTimer)
  settleTimer = setTimeout(settle, SETTLE_MS)
}

function isPeer(clientId: string | undefined) {
  return !!session.value?.sync.peers().some(peer => peer.clientId === clientId)
}

function isOwnSave(value: string | null | undefined) {
  return !!session.value?.saves.has(value ?? null)
}

function isOutside(value: string | null | undefined) {
  if (isPeer(metadata()?.lastWrite?.clientId)) {
    return false
  }
  const at = version()
  return at ? !session.value!.saves.hasVersion(at) : !isOwnSave(value)
}

function isRestoredDraft(iri: string) {
  const published = $cwa.resources.findPublishedComponentIri(iri).value
  return !!published && published !== iri && isUnsigned()
}

function isUnsigned() {
  return !!version() && !metadata()?.lastWrite
}

function caretIn(previous: Editor | undefined): Caret {
  const selection = document.getSelection()
  if (!previous || !selection?.anchorNode || !selection.focusNode || !previous.view.dom.contains(selection.anchorNode)) {
    return
  }
  try {
    return { from: previous.view.posAtDOM(selection.anchorNode, selection.anchorOffset), to: previous.view.posAtDOM(selection.focusNode, selection.focusOffset) }
  }
  catch {
    return
  }
}

function focusTaken() {
  const active = document.activeElement
  const dom = editorElement()
  return !!active && active !== document.body && !(dom && active.contains(dom))
}

function besideClicked() {
  const clicked = document.getSelection()?.anchorNode?.parentElement?.closest('.ProseMirror')
  return !!clicked && clicked !== editorElement() && document.activeElement !== document.body && !!document.activeElement?.contains(clicked)
}

function build(shared?: Shared, wantsFocus = false, pressed?: ReturnType<typeof holdKeys>) {
  const previous = editor.value
  const focus = wantsFocus && !focusTaken() && !besideClicked()
  const caret = focus ? caretIn(previous) : undefined
  let rendered = !shared
  const editable = !disabled.value && (!!shared || alone.value)
  cursorChannel = shared?.channel
  bound = !!shared
  editor.value = new Editor({
    ...(shared ? {} : { content: html.value }),
    parseOptions,
    editorProps: {
      attributes: {
        role: editable ? 'textbox' : 'presentation',
        class: props.editorClasses || '',
      },
    },
    extensions: editorExtensions(shared),
    onCreate: ({ editor: created }) => {
      rendered = true
      if (focus && !focusTaken()) {
        created.commands.setTextSelection(caret ?? created.state.selection)
        created.view.focus()
      }
      created.view.hasFocus() && pressed?.typeInto(created.view)
      pressed?.stop()
    },
    onUpdate: ({ editor: changed, transaction }) => {
      if (!editable || !(rendered || changed.view.hasFocus())) {
        return
      }
      if (!shared) {
        save(changed)
        return
      }
      if (isLocal(transaction)) {
        holding ? typed = true : save(changed)
      }
      saver.value && settleSoon()
    },
    editable,
  })
  editorKey.value++
  previous && nextTick(() => previous.destroy())
}

function showRemoteCursors() {
  cursorChannel?.setRemote((session.value?.sync.peers() ?? []).filter(peer => inField.value.includes(peer.clientId)).map(peer => ({
    ...peer,
    name: senders.get(peer.clientId)?.name ?? 'Someone',
    colour: senders.get(peer.clientId)?.colour ?? '#a8a29e',
  })))
}

function letGo() {
  const current = editor.value
  typed && current && !sameContent(current, html.value) && save(current)
  holding = typed = false
}

function applyAsEdit(base: Uint8Array | undefined, value = html.value) {
  const current = editor.value
  const doc = session.value?.doc
  if (base && doc && current && !sameContent(current, value)) {
    Y.applyUpdate(doc, htmlEdit(base, value, schema, parseOptions))
  }
}

function awaitWriter(value: string | null | undefined) {
  clearTimeout(unsigned?.timer)
  unsigned = { html: value, version: version()!, base: Y.encodeStateAsUpdate(session.value!.doc), timer: setTimeout(applyUnsigned, WRITER_MS) }
}

function forgetUnsigned() {
  clearTimeout(unsigned?.timer)
  unsigned = undefined
}

function applyUnsigned() {
  const { html: value, version: at, base } = unsigned!
  forgetUnsigned()
  saver.value && !session.value!.saves.hasVersion(at) && applyAsEdit(base, value)
  settleSoon()
}

function takeOwnAnswer() {
  const at = version()
  if (!at || !session.value!.saves.hasVersion(at)) {
    return false
  }
  saver.value && html.value === storedHtml() && applyAsEdit(session.value!.saves.docOf(at))
  settleSoon()
  return true
}

function reconcile() {
  const current = editor.value
  if (!current || unanswered || sameContent(current, html.value)) {
    return
  }
  if (session.value!.sync.hasPeers() && takeOwnAnswer()) {
    return
  }
  if (company.value) {
    if (isOutside(html.value)) {
      isUnsigned() ? awaitWriter(html.value) : saver.value && applyRemoteContent(current, html.value)
    }
    return
  }
  if (!live.value.length) {
    applyRemoteContent(current, html.value)
    return
  }
  holding = true
  unanswered = { base: Y.encodeStateAsUpdate(session.value!.doc), timer: setTimeout(() => answer(false), ANSWER_MS) }
}

function answer(heardBack: boolean) {
  if (!unanswered) {
    return
  }
  clearTimeout(unanswered.timer)
  const { base } = unanswered
  unanswered = undefined
  if (!heardBack || (saver.value && isOutside(html.value))) {
    applyAsEdit(base)
  }
  letGo()
}

function endSession() {
  stopHearing?.()
  stopHearing = undefined
  clearTimeout(settleTimer)
  clearTimeout(unanswered?.timer)
  keys?.stop()
  keys = undefined
  unanswered = undefined
  holding = typed = false
  forgetUnsigned()
  const deleted = draftDeleted()
  if (deleted) {
    ready.value && saver.value && session.value?.state.save(draft!.html)
    draft = undefined
  }
  session.value?.release(deleted || readOnly.value)
  session.value = undefined
  ready.value = false
}

async function startSession(focus: boolean) {
  endSession()
  keys = focus ? holdKeys(() => !focusTaken()) : undefined
  const published = $cwa.resources.findPublishedComponentIri(props.iri).value ?? props.iri
  const held = acquireYSession($cwa, `${published}#${props.field}`, {
    send: data => send(event, data),
    others: () => live.value.length > 0,
    html: () => html.value,
    ...yjsContent(schema, parseOptions),
    state: doc => createCollaborationState($cwa.cwaFetch.fetch, { iri: () => published, isPageData: () => $cwa.resources.getResourceTypeFromIri(published) === CwaResourceTypes.PAGE_DATA, field: props.field, encode: () => Y.encodeStateAsUpdate(doc) }),
    frozen: () => readOnly.value,
    outside: isOutside,
  })
  session.value = held
  const stop = held.sync.onChange(() => heard.value++)
  if (!await held.loaded || session.value !== held) {
    stop()
    return
  }
  stopHearing = stop
  build({ doc: held.doc, channel: createCursorChannel(cursor => held.sync.setCursor(cursor)) }, focus, keys)
  showRemoteCursors()
  holding = !sameContent(editor.value!, html.value)
  await held.ready
  if (session.value !== held) {
    return
  }
  const start = held.claim()
  ready.value = true
  const lacksRestored = !!restored.value && !sameContent(editor.value!, html.value)
  const justRestored = lacksRestored && Date.now() - restored.value!.at < REJOIN_MS
  restored.value = undefined
  const unchangedSinceAlpha4 = start === 'ahead' && yjsContent(alpha4Schema, parseOptions).shows(held.doc, html.value)
  if (start === 'stale' || unchangedSinceAlpha4 || (lacksRestored && start === 'ahead')) {
    applyAsEdit(held.base)
  }
  else if (justRestored && saver.value) {
    applyAsEdit(Y.encodeStateAsUpdate(held.doc))
  }
  typed ||= start === 'ahead'
  letGo()
  settleSoon()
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
  disabled.value || alone.value || startSession(false)
})

onBeforeUnmount(() => {
  endSession()
  editor.value?.destroy()
})

watch([() => props.iri, () => storedHtml()], ([iri, html]) => {
  const published = $cwa.resources.findPublishedComponentIri(iri).value
  if (published && published !== iri && $cwa.resources.getResource(iri).value?.data) {
    draft = { iri, published, html }
  }
}, { immediate: true, flush: 'sync' })

watch(readOnly, viewing => viewing && endSession(), { flush: 'sync' })

watch([version, () => metadata()?.lastWrite?.clientId, () => storedHtml()], ([at, writer, stored]) => {
  if (!at || !writer) {
    return
  }
  if (isPeer(writer)) {
    if (at === unsigned?.version) {
      forgetUnsigned()
      settleSoon()
    }
    return
  }
  session.value?.saves.answered(at, stored ?? null)
}, { flush: 'sync' })

watch(live, (now, before) => {
  before.filter(clientId => !now.includes(clientId)).forEach(clientId => session.value?.sync.forget(clientId))
})

watch(saver, isSaver => isSaver && settleSoon())

watch([heard, inField], showRemoteCursors)

watch(() => state.value.status === 'saving', (submitting, before) => {
  before && !submitting && saver.value && settleSoon()
})

watch([remoteChange, company], ([change], [before]) => {
  const current = editor.value
  if (!change || !company.value || !current || (change === before && !isPeer(metadata()?.lastWrite?.clientId))) {
    return
  }
  if (sameContent(current, change.value as string | null | undefined)) {
    change.accept()
    return
  }
  isUnsigned() && awaitWriter(change.value as string | null | undefined)
  save(current)
  change.keep()
})

watch([html, () => props.iri], ([value, iri], [, before]) => {
  const current = editor.value
  if (!current || (iri !== before && (!disabled.value || !!session.value) && !isRestoredDraft(iri)) || sameContent(current, value)) {
    return
  }
  if (!bound) {
    applyRemoteContent(current, value)
    return
  }
  ready.value && reconcile()
})

watch(caughtUp, isCaughtUp => isCaughtUp && answer(true))

watch([disabled, alone, () => props.iri, readOnly], ([disabled, isAlone], [wasDisabled, wasAlone, , wasViewing]) => {
  if (disabled === wasDisabled && (disabled || (isAlone === wasAlone && !draftDeleted()))) {
    return
  }
  const focus = wasDisabled && !wasViewing
  endSession()
  if (disabled || isAlone) {
    build(undefined, focus)
    return
  }
  wasDisabled || build()
  startSession(focus)
})

const linkAt = ref<{ x: number, y: number }>()
const linkOpen = ref(false)
const linkHref = ref<string | null>(null)
const linkNewTab = ref(false)

function showLinkManager(event: MouseEvent) {
  if (!editor.value) return
  const { href, target } = editor.value.getAttributes('link')
  const { left, bottom } = (event.currentTarget as HTMLElement).getBoundingClientRect()
  linkHref.value = href ?? null
  linkNewTab.value = target === '_blank'
  linkAt.value = { x: left, y: bottom }
  linkOpen.value = true
}

function applyLink({ href, newTab }: { href: string, newTab: boolean }) {
  editor.value?.chain().focus().extendMarkRange('link').setLink({ href, target: newTab ? '_blank' : null }).run()
}

function removeLink() {
  editor.value?.chain().focus().extendMarkRange('link').unsetLink().run()
}

watch(linkOpen, (open) => {
  !open && editor.value?.commands.focus()
})

// Marks a passage's language, so a screen reader reads it in that language (WCAG 3.1.2).
const languageAt = ref<{ x: number, y: number }>()
const languageOpen = ref(false)
const languageLang = ref<string | null>(null)
const languageDir = ref<string | null>(null)

function showLanguageManager(event: MouseEvent) {
  if (!editor.value) return
  const { lang, dir } = editor.value.getAttributes('language')
  const { left, bottom } = (event.currentTarget as HTMLElement).getBoundingClientRect()
  languageLang.value = lang ?? null
  languageDir.value = dir ?? null
  languageAt.value = { x: left, y: bottom }
  languageOpen.value = true
}

function applyLanguage({ lang, dir }: { lang: string, dir?: 'ltr' | 'rtl' }) {
  editor.value?.chain().focus().extendMarkRange('language').setLanguage({ lang, dir: dir ?? null }).run()
}

function removeLanguage() {
  editor.value?.chain().focus().extendMarkRange('language').unsetLanguage().run()
}

watch(languageOpen, (open) => {
  !open && editor.value?.commands.focus()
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
</style>
