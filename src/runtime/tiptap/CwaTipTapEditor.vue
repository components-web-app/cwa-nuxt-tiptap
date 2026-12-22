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
      v-if="shownChange"
      :change="shownChange"
      class="cwa-tiptap-conflict"
    />
  </CwaUiFieldPresence>
</template>

<script lang="ts" setup>
import { Placeholder } from '@tiptap/extensions'
import { Collaboration } from '@tiptap/extension-collaboration'
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import {
  Editor,
  EditorContent,
} from '@tiptap/vue-3'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type * as Y from 'yjs'
import { BLOCKS, SELECTION_MENU, STYLES, press, shown, shows } from './buttons'
import type { EditorButtons } from './buttons'
import { applyRemoteContent } from './remote-content'
import { mergeConfigs } from './config'
import { parseOptions, textExtensions } from './extensions'
import { holdKeys } from './held-keys'
import { focusEnd } from './focus-end'
import { useTouchPanel } from './touch-panel'
import { FORBIDDEN, sharedTextName } from '../co-editing/shared-text'
import { closeTabSocket, holdSharedText } from '../co-editing/socket'
import { askAboutReplaced } from '../co-editing/replaced'
import { caretFor, relabel } from './caret'
import siteConfigs from '#build/cwa-tiptap-config'
import { useCwa, useCwaFieldSaver, useCwaInlineEditor, useCwaRealtime, useNuxtApp, useRuntimeConfig } from '#imports'
import { CwaUiFieldPresence, CwaUiLanguagePopover, CwaUiLinkPopover, CwaUiRemoteChangeConflict } from '#components'
import type { HtmlEditorProps } from '../html-field/html-editor'

type CwaResource = NonNullable<Parameters<ReturnType<typeof useCwaFieldSaver>['saved']>[0]>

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
const FLUSH_MS = 10_000

const { model: html, remoteChange, focusListeners, readOnly } = props.model
const $cwa = useCwa()
const baseURL = useRuntimeConfig().app.baseURL
const { peers } = useCwaRealtime(() => props.iri)

type Shared = { doc: Y.Doc, provider: HocuspocusProvider }
type Caret = { from: number, to: number } | undefined

const editor = shallowRef<Editor>()
// The menus register their plugin on mount only, so their wrapper remounts on each new editor (#222).
const editorKey = ref(0)
const shared = shallowRef<Shared & { release: () => void }>()
const signedOut = ref(false)
const refused = ref(false)
const savedTo = ref<string>()
let unsaved = false
let keys: ReturnType<typeof holdKeys> | undefined
let bound = false
let flushed: ((resource: CwaResource | false) => void) | undefined

const disabled = computed(() => props.disabled || readOnly.value || signedOut.value || refused.value)
const hasDraft = computed(() => ($cwa.resources.findDraftComponentIri(props.iri).value ?? props.iri) !== props.iri)
const choseLive = ref(false)
watch(() => [$cwa.admin?.resourceStackManager.forcePublishedVersion?.value === true, hasDraft.value] as const, ([forced, draft], before) => {
  choseLive.value = forced && draft && !before?.[0]
}, { immediate: true })
const publishedOf = new Map<string, string>()
function publishedIri(iri: string) {
  const published = $cwa.resources.findPublishedComponentIri(iri).value
  published && publishedOf.set(iri, published)
  return published ?? publishedOf.get(iri) ?? iri
}
const alone = computed(() => $cwa.resources.isNewResource(props.iri) || choseLive.value)
const me = computed(() => ({ userId: $cwa.auth?.user?.['@id'] as string | undefined, color: '#a8a29e' }))
const carets = caretFor({ ownUserId: () => me.value.userId, peer: userId => peers.value.find(peer => peer.user.id === userId) })
const name = computed(() => sharedTextName(publishedIri(props.iri), props.field))
const savesTo = computed(() => (disabled.value && !refused.value) || alone.value ? undefined : savedTo.value ?? props.iri)
const saver = useCwaFieldSaver(savesTo, props.field, { flush, label: props.label ?? 'Content' })
const shownChange = computed(() => saver.remoteChange.value ?? remoteChange.value)
watch(name, () => savedTo.value = undefined)
watch(() => !!saver.remoteChange.value, deciding => bound && !disabled.value && editor.value?.setEditable(!deciding))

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
  ]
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

function build(with_?: Shared, wantsFocus = false, pressed?: ReturnType<typeof holdKeys>) {
  const previous = editor.value
  const focus = wantsFocus && !focusTaken() && !besideClicked()
  const caret = focus ? caretIn(previous) : undefined
  let rendered = !with_
  const editable = !disabled.value && (!!with_ || alone.value) && !(with_ && saver.remoteChange.value)
  bound = !!with_
  editor.value = new Editor({
    ...(with_ ? {} : { content: html.value }),
    parseOptions,
    editorProps: {
      attributes: {
        role: editable ? 'textbox' : 'presentation',
        class: props.editorClasses || '',
      },
    },
    extensions: editorExtensions(with_),
    onCreate: ({ editor: created }) => {
      rendered = true
      if (focus && !focusTaken()) {
        created.commands.setTextSelection(caret ?? created.state.selection)
        created.view.focus()
      }
      created.view.hasFocus() && pressed?.typeInto(created.view)
      pressed?.stop()
    },
    onUpdate: ({ editor: changed }) => {
      if (with_ || !editable || !(rendered || changed.view.hasFocus())) {
        return
      }
      html.value = changed.isEmpty ? null : site.toStoredHtml(changed.getHTML())
    },
    editable,
  })
  editorKey.value++
  previous && nextTick(() => previous.destroy())
}

function lastWriteOf(iri: string) {
  const metadata = ($cwa.resources.getResource(iri).value?.data as CwaResource | undefined)?._metadata as { version?: number, lastWrite?: { userId?: string } } | undefined
  return metadata?.lastWrite?.userId ? { version: metadata.version, userId: metadata.lastWrite.userId } : undefined
}

function writerOf(id: string) {
  const [kind, version] = id.split(' ')
  const written = lastWriteOf(kind === 'l' ? publishedIri(props.iri) : kind!)
  if (!written || String(written.version) !== version) {
    return undefined
  }
  const peer = peers.value.find(found => found.user.id === written.userId)
  return { self: written.userId === me.value.userId, ...(peer && { user: { id: written.userId, name: peer.name, isSelf: peer.isSelf } }) }
}

function askToSave() {
  shared.value?.provider.sendStateless('flush')
}

function heard(payload: string) {
  const message = JSON.parse(payload) as { saving?: boolean, saved?: CwaResource, failed?: number }
  if (message.saving) {
    saver.saving()
  }
  else if (message.saved) {
    unsaved = false
    savedTo.value = message.saved['@id'] === props.iri ? undefined : message.saved['@id']
    saver.saved(message.saved)
    flushed?.(message.saved)
  }
  else if (message.failed !== undefined) {
    saver.failed(`The site's server could not save this text (${message.failed})`, askToSave)
    flushed?.(false)
  }
}

function flush(): Promise<CwaResource | false> {
  if (!shared.value) {
    return Promise.resolve(($cwa.resources.getResource(props.iri).value?.data as CwaResource | undefined) ?? false)
  }
  return new Promise<CwaResource | false>((resolve) => {
    const timer = setTimeout(() => settle(false), FLUSH_MS)
    function settle(resource: CwaResource | false) {
      clearTimeout(timer)
      flushed = undefined
      resolve(resource)
    }
    flushed = settle
    askToSave()
  })
}

function disconnect() {
  keys?.stop()
  keys = undefined
  flushed?.(false)
  shared.value?.release()
  shared.value = undefined
}

function connect(focus: boolean) {
  disconnect()
  keys = focus ? holdKeys(() => !focusTaken()) : undefined
  const { provider, release } = holdSharedText(name.value, baseURL)
  const doc = provider.document
  const onStateless = ({ payload }: { payload: string }) => heard(payload)
  const onFailed = () => {
    refused.value = true
    saver.failed('You can no longer edit this text. Sign in again to go on.')
  }
  const onClose = ({ event }: { event?: { code?: number } }) => event?.code === FORBIDDEN && onFailed()
  const asked = askAboutReplaced(doc, saver, id => provider.sendStateless(JSON.stringify({ keep: id })), writerOf)
  const stopWriter = watch(() => lastWriteOf(publishedIri(props.iri)) ?? lastWriteOf(props.iri), () => asked.check())
  const onUpdate = (_update: Uint8Array, origin: unknown) => {
    if (origin !== provider && !unsaved) {
      unsaved = true
      saver.pending()
    }
  }
  const current: Shared & { release: () => void } = {
    doc,
    provider,
    release() {
      provider.off('stateless', onStateless)
      provider.off('authenticationFailed', onFailed)
      provider.off('close', onClose)
      provider.off('synced', onSynced)
      doc.off('update', onUpdate)
      asked.stop()
      stopWriter()
      release()
    },
  }
  function onSynced() {
    if (shared.value === current && !bound) {
      build(current, focus, keys)
      keys = undefined
    }
  }
  shared.value = current
  provider.on('stateless', onStateless)
  provider.on('authenticationFailed', onFailed)
  provider.on('close', onClose)
  provider.on('synced', onSynced)
  doc.on('update', onUpdate)
  provider.synced && onSynced()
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
  stopHooks.forEach(stop => stop())
  disconnect()
  editor.value?.destroy()
})

watch(html, (value) => {
  const current = editor.value
  current && !bound && applyRemoteContent(current, value)
})

watch(storedHtml, () => shared.value?.provider.sendStateless('refresh'))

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
