// The page around a mounted CwaTipTapEditor: its field's model, a $cwa with its draft and published versions, and what a spec reads off the editor.
import { computed, reactive, ref } from 'vue'
import { vi } from 'vitest'
import type { VueWrapper } from '@vue/test-utils'
import type { Editor } from '@tiptap/core'
import { takeOver } from '../../src/runtime/tiptap/held-over'
import type { FocusedPeer } from '#cwa/composables/cwa-resource-model'
import { NEW_RESOURCE_IRI } from '#cwa/storage/stores/resources/state'
import { CwaServices } from '#cwa/cwa-services'
import type { CwaEvents } from '#cwa/events/cwa-events'

export const LIVE = '/component/html_contents/1'
export const DRAFT = '/component/html_contents/1-draft'
export const TEXT = `${LIVE}#html`

export function resourceModel(html: string | null, iri = () => LIVE) {
  const stored = ref<string | null>(html)
  const viewed = ref<string>()
  const readOnly = ref(false)
  const focused = ref<FocusedPeer[]>([])
  const writes: (string | null | undefined)[] = []
  return {
    stored,
    viewed,
    readOnly,
    writes,
    field: {
      model: computed<string | null | undefined>({ get: () => viewed.value ?? stored.value, set: (value) => {
        writes.push(value)
        readOnly.value || (stored.value = value ?? null)
      } }),
      remoteChange: computed(() => undefined),
      focusedBy: computed(() => focused.value),
      focusListeners: { onFocusin: vi.fn(), onFocusout: vi.fn(), onPointerdown: vi.fn() },
      state: computed(() => ({ status: 'idle', waiting: false, slow: false })),
      editorKey: { iri, field: 'html' },
      readOnly: computed(() => readOnly.value),
    },
  }
}

export function pageOf(events: CwaEvents, html: (iri: string) => string | null | undefined) {
  const versions = reactive({ draft: undefined as string | undefined, forceLive: undefined as boolean | undefined })
  const cwa = {
    services: new CwaServices(),
    events,
    auth: { user: { '@id': '/users/me' } },
    admin: { resourceStackManager: { forcePublishedVersion: computed(() => versions.forceLive) } },
    resourcesManager: { registerPendingUpdate: vi.fn(() => () => {}), storeResource: vi.fn() },
    resources: {
      isNewResource: (iri: string) => iri === NEW_RESOURCE_IRI,
      getResource: (iri: string) => computed(() => ({ data: { '@id': iri, 'html': html(iri), '_metadata': {} } })),
      findPublishedComponentIri: (iri: string) => computed(() => iri === DRAFT || iri === LIVE ? LIVE : undefined),
      findDraftComponentIri: (iri: string) => computed(() => iri === DRAFT ? DRAFT : iri === LIVE ? versions.draft : undefined),
    },
  }
  return { cwa, versions }
}

export function editorOf(on: VueWrapper): Editor | undefined {
  return (on.vm as unknown as { editor?: Editor }).editor
}

export const isShared = (editor: Editor | undefined) => !!editor?.extensionManager.extensions.some(extension => extension.name === 'collaboration')

export const readOnly = (editor: Editor) => editor.view.dom.getAttribute('aria-readonly') === 'true'

export const endOf = (editor: Editor) => editor.state.doc.content.size - 1

export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export function pressKey(key: string, options: KeyboardEventInit = {}, target: EventTarget = document.activeElement ?? document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
  target.dispatchEvent(event)
  return event
}

export function unmountAll(wrappers: VueWrapper[], texts = [TEXT]) {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  texts.forEach(text => takeOver(text, () => false, () => false, () => {})?.keys.stop())
}
