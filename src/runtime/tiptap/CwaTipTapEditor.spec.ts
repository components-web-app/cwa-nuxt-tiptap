import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, nextTick, reactive, ref, toValue, watch } from 'vue'
import type { MaybeRefOrGetter } from 'vue'
import type { Editor } from '@tiptap/core'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaFieldSaver, useCwaRealtime } from '#imports'
import type { CwaFieldSaver, CwaFieldSaverOptions } from '#cwa/composables/cwa-field-saver'
import type { RealtimePeer } from '#cwa/composables/cwa-realtime'
import { useRuntimeConfig } from '#imports'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import type { FocusedPeer } from '#cwa/composables/cwa-resource-model'
import { NEW_RESOURCE_IRI } from '#cwa/storage/stores/resources/state'
import { CwaServices } from '#cwa/cwa-services'
import { CwaUiLinkPopover } from '#components'
import type { CwaTipTapConfig } from './config'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { axe } from '../../../test/utils/axe'
import { answerFlush, FIELD, fakeRelay as server } from '../../../test/utils/fake-relay'
import { JOIN_MS, UNREACHABLE_MESSAGE } from '../co-editing/connection'
import { CwaEvents } from '#cwa/events/cwa-events'
import { CWA_EVENTS } from '#cwa/events/event-map'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'

const siteConfigs = vi.hoisted(() => [] as CwaTipTapConfig[])
vi.mock('#build/cwa-tiptap-config', () => ({ default: siteConfigs }))
const baseURLs = vi.hoisted(() => [] as string[])
vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/fake-relay')).fakeRelay.hocuspocus)
vi.mock('../co-editing/socket', async (importOriginal) => {
  const { fakeRelay } = await import('../../../test/utils/fake-relay')
  const socket = fakeRelay.tabbed(await importOriginal<typeof import('../co-editing/socket')>())
  return {
    ...socket,
    holdSharedText: (name: string, baseURL: string) => {
      baseURLs.push(baseURL)
      return socket.holdSharedText(name, baseURL)
    },
  }
})
const saver = vi.hoisted(() => ({ calls: [] as unknown[][], iri: undefined as undefined | (() => string | undefined), flush: undefined as undefined | (() => Promise<unknown>), retry: undefined as undefined | (() => void) }))
mockNuxtImport<typeof useCwaFieldSaver>('useCwaFieldSaver', () => {
  return (iri: MaybeRefOrGetter<string | undefined>, field: string, options: CwaFieldSaverOptions) => {
    saver.iri = () => toValue(iri)
    saver.flush = options.flush
    return {
      pending: () => saver.calls.push(['pending', field]),
      saving: () => saver.calls.push(['saving']),
      saved: (resource?: unknown) => saver.calls.push(['saved', resource]),
      failed: (message: string, retry?: () => void) => {
        saver.retry = retry
        saver.calls.push(['failed', message])
      },
      conflict: () => saver.calls.push(['conflict']),
      resolved: () => saver.calls.push(['resolved']),
      remoteChange: computed(() => deciding.value),
    }
  }
})

const LIVE = '/component/html_contents/1'
const textRoom = (iri: string) => `${iri}#html@0`
const DRAFT = '/component/html_contents/1-draft'
const OLD = '<p>An old version</p>'

const current = vi.hoisted(() => ({ cwa: undefined as unknown }))
const events = new CwaEvents(CWA_EVENTS)
mockNuxtImport('useCwa', () => () => current.cwa)
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => presence.value), send: () => true, on: () => () => {} }))

const drafted = ref<Record<string, string>>({})
const deciding = ref<CwaFieldSaver['remoteChange']['value']>()
const presence = ref<RealtimePeer[]>([])
const mounted: VueWrapper[] = []
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function resourceModel(html: string | null) {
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
      editorKey: { iri: () => LIVE, field: 'html' },
      readOnly: computed(() => readOnly.value),
    },
  }
}

function cwaFor(html: (iri: string) => string | null | undefined, versions: { published?: (iri: string) => string | undefined, draft?: (iri: string) => string | undefined } = {}) {
  return {
    services: new CwaServices(),
    events,
    auth: { user: { '@id': '/users/me' } },
    resourcesManager: { registerPendingUpdate: vi.fn(() => () => {}), storeResource: vi.fn() },
    resources: {
      isNewResource: (iri: string) => iri === NEW_RESOURCE_IRI,
      getResource: (iri: string) => computed(() => ({ data: { '@id': iri, 'html': html(iri), '_metadata': {} } })),
      findPublishedComponentIri: (iri: string) => computed(() => versions.published?.(iri)),
      findDraftComponentIri: (iri: string) => computed(() => versions.draft?.(iri) ?? drafted.value[iri]),
    },
  }
}

async function mountEditor(html: string | null = '<p>Hello there</p>', options: { iri?: string, disabled?: boolean, tab?: string, props?: Record<string, unknown> } = {}) {
  const model = resourceModel(html)
  const iri = options.iri ?? LIVE
  server.seeds[textRoom(iri)] ??= html
  server.inTab(options.tab ?? 'me')
  const cwa = cwaFor(() => model.viewed.value ?? model.stored.value)
  current.cwa = cwa
  const wrapper = mount(CwaTipTapEditor, { props: { model: model.field as any, iri, field: 'html', disabled: options.disabled, ...options.props }, attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => editorOf(wrapper)!
  await vi.waitFor(() => expect([editor()?.isEditable, editor()?.isInitialized]).toEqual([!options.disabled, true]), { timeout: 4000 })
  return { ...model, wrapper, cwa, editor }
}

function editorOf(on: VueWrapper): Editor | undefined {
  return (on.vm as unknown as { editor?: Editor }).editor
}

const readOnly = (editor: Editor) => editor.view.dom.getAttribute('aria-readonly') === 'true'

function isShared(editor: Editor) {
  return editor.extensionManager.extensions.some(extension => extension.name === 'collaboration')
}

function end(editor: Editor) {
  return editor.state.doc.content.size - 1
}

afterEach(() => {
  deciding.value = undefined
  vi.useRealTimers()
  drafted.value = {}
  saver.calls = []
  saver.retry = undefined
  baseURLs.length = 0
  siteConfigs.length = 0
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  server.reset()
  document.body.innerHTML = ''
})

describe('CwaTipTapEditor: the field on the page', () => {
  test('the bar\'s Edit on page finds it only while it is editable, and opening it focuses it with the caret at the end', async () => {
    const { findInlineEditor, openInlineEditor } = await import('#cwa/admin/editing/inline-editors')
    const disabled = await mountEditor('<p>Hello</p>', { disabled: true })
    expect(findInlineEditor(disabled.cwa as never, { iri: () => LIVE, field: 'html' })).toBeUndefined()
    disabled.wrapper.unmount()

    const { editor, cwa } = await mountEditor('<p>Hello</p>')
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    const found = findInlineEditor(cwa as never, { iri: () => LIVE, field: 'html' })!
    expect(found.element()).toBe(editor().view.dom)

    openInlineEditor(found)
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    expect(editor().state.selection.from).toBe(end(editor()))
  })

  test('a line at the end stays when Edit on page puts the cursor after it', async () => {
    const { findInlineEditor, openInlineEditor } = await import('#cwa/admin/editing/inline-editors')
    const { editor, cwa } = await mountEditor('<p>Hello</p><hr>')
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))

    openInlineEditor(findInlineEditor(cwa as never, { iri: () => LIVE, field: 'html' })!)
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))

    expect(editor().getHTML()).toBe('<p>Hello</p><hr>')
  })

  test('the editable editor is a multi-line textbox named for its field, and the read-only one is not a textbox at all', async () => {
    const readOnly = await mountEditor('<p>Hello</p>', { disabled: true })
    expect(readOnly.editor().view.dom.getAttribute('role')).toBe('presentation')
    expect(await axe(document.body)).toHaveNoViolations()
    readOnly.wrapper.unmount()

    const { editor } = await mountEditor('<p>Hello</p>')
    await vi.waitFor(() => expect([isShared(editor()), editor().view.dom.getAttribute('aria-label')]).toEqual([true, 'Content']))
    expect(editor().view.dom.getAttribute('role')).toBe('textbox')
    expect(editor().view.dom.getAttribute('aria-multiline')).toBe('true')
  })

  test('says it is ready once, only when its text is in the page', async () => {
    const shownWhenReady: boolean[] = []
    const model = resourceModel('<p>Hello there</p>')
    server.seeds[textRoom(LIVE)] = '<p>Hello there</p>'
    current.cwa = cwaFor(() => model.stored.value)
    const wrapper = mount(CwaTipTapEditor, {
      props: { model: model.field as any, iri: LIVE, field: 'html', onReady: () => shownWhenReady.push(!!document.querySelector('.ProseMirror')?.textContent?.includes('Hello there')) },
      attachTo: document.body,
    })
    mounted.push(wrapper)

    await vi.waitFor(() => expect(isShared(editorOf(wrapper)!)).toBe(true))
    await wait(50)
    expect(shownWhenReady).toEqual([true])
  })

  test('each formatting button in the menus says whether its style is on where the caret is, as a toggle a screen reader can read', async () => {
    const { wrapper, editor } = await mountEditor('<p><strong>Hello</strong> there</p>')
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))

    editor().commands.setTextSelection(3)
    await nextTick()

    const toggles = [BubbleMenu, FloatingMenu].flatMap(menu => [...(wrapper.getComponent(menu).element as HTMLElement).querySelectorAll('button:not([aria-haspopup])')])
    const pressed = Object.fromEntries(toggles.map(button => [button.textContent!.trim(), button.getAttribute('aria-pressed')]))
    expect(pressed).toMatchObject({ 'Bold': 'true', 'Italic': 'false', 'H1': 'false', 'Bullet List': 'false' })
    expect(Object.values(pressed).every(value => value === 'true' || value === 'false')).toBe(true)
  })

  test('focusing, leaving and pointing at the text reach the field\'s presence, so the others see who is in this field', async () => {
    const { wrapper, field } = await mountEditor()
    const text = wrapper.find('[contenteditable]')

    await text.trigger('pointerdown')
    await text.trigger('focusin')
    await text.trigger('focusout')

    expect([field.focusListeners.onPointerdown, field.focusListeners.onFocusin, field.focusListeners.onFocusout].map(listener => listener.mock.calls.length)).toEqual([1, 1, 1])
  })

  test('pressing a menu button never takes focus from the editor, so the field stays focused for the others', async () => {
    const { wrapper } = await mountEditor()

    const buttons = [BubbleMenu, FloatingMenu].flatMap(menu => [...(wrapper.getComponent(menu).element as HTMLElement).querySelectorAll('button')])
    expect(buttons.map(button => button.textContent!.trim())).toEqual(expect.arrayContaining(['H1', 'Bold', 'Link', 'Bullet List']))
    for (const button of buttons) {
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      button.dispatchEvent(press)
      expect(press.defaultPrevented).toBe(true)
    }
  })
})

describe('CwaTipTapEditor: stored HTML as it comes and goes', () => {
  test.each([
    ['a heading\'s id, so a #pricing link still reaches it', '<h2 id="pricing">Pricing</h2><p>Hello</p>', '<h2 id="pricing">Pricing</h2><p>Hello</p>'],
    ['spaces typed in a row, shown with pre-wrap', '<p>Hello  there</p>', '<p>Hello  there</p>'],
    ['no empty paragraphs between blocks written on separate lines', '<p>One</p>\n    <p>Two</p>', '<p>One</p><p>Two</p>'],
    ['a new-tab link\'s rel as the API stores it', '<p><a target="_blank" rel="noopener noreferrer" href="/a">Hi</a></p>', '<p><a target="_blank" rel="noopener noreferrer" href="/a">Hi</a></p>'],
  ])('keeps %s, read-only and shared, writing nothing', async (_, html, shown) => {
    const readOnly = await mountEditor(html, { disabled: true })
    expect(readOnly.editor().getHTML()).toBe(shown)
    readOnly.wrapper.unmount()

    const { editor, writes } = await mountEditor(html)
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await wait(20)

    expect([editor().getHTML(), writes]).toEqual([shown, []])
  })

  test('joins its shared text under the site\'s base URL', async () => {
    const app = useRuntimeConfig().app
    const base = app.baseURL
    app.baseURL = '/sub/'
    onTestFinished(() => {
      app.baseURL = base
    })
    const { editor } = await mountEditor('<p>Hello</p>')
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))

    expect(baseURLs).toEqual(['/sub/'])
  })

  test('typing in a shared text never writes the field\'s model, so the module never holds it as unsent', async () => {
    const { editor, writes } = await mountEditor('<p>Hello</p>')
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))

    editor().commands.insertContentAt(6, ' world')
    await wait(20)

    expect(writes).toEqual([])
    expect(server.serverText(textRoom(LIVE))).toBe('<paragraph>Hello world</paragraph>')
  })

  test('Apply sends a new tab link with the rel the API stores', async () => {
    const { wrapper, editor, stored } = await mountEditor('<p><a rel="sponsored" href="/a">Hello</a> there</p>', { iri: NEW_RESOURCE_IRI })
    editor().commands.setTextSelection({ from: 1, to: 6 })

    await wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Link')!.trigger('click')
    wrapper.getComponent(CwaUiLinkPopover).vm.$emit('apply', { href: '/b', newTab: true })
    await nextTick()

    expect(stored.value).toBe('<p><a target="_blank" rel="sponsored noopener noreferrer" href="/b">Hello</a> there</p>')
  })

  test('toStoredHtml rewrites what is saved, and an empty editor saves nothing', async () => {
    siteConfigs.push({ toStoredHtml: html => html.replaceAll('<p>', '<p data-stored="">') })
    const { editor, stored } = await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })

    editor().commands.insertContentAt(6, ' world')
    expect(stored.value).toBe('<p data-stored="">Hello world</p>')

    editor().commands.clearContent(true)
    expect(stored.value).toBeNull()
  })

  test('a component not added yet is edited on its own, through the field\'s model, with no shared text', async () => {
    const { editor, stored } = await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })
    await wait(50)

    editor().commands.insertContentAt(6, ' world')

    expect(stored.value).toBe('<p>Hello world</p>')
    expect(server.held).toEqual([])
  })

  test('a component not added yet joins its shared text once it is added', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })
    server.seeds[textRoom(LIVE)] = '<p>Hello</p>'

    await wrapper.setProps({ iri: LIVE })

    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    expect(server.held).toEqual([textRoom(LIVE)])
  })
})

describe('CwaTipTapEditor: selecting and the caret', () => {
  test('selecting the component keeps the caret where it was clicked, and focuses the editor', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    document.getSelection()!.collapse(editor().view.dom.querySelector('p')!.firstChild!, 5)

    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect([editor().isEditable, isShared(editor())]).toEqual([true, true]))

    await vi.waitFor(() => expect(editor().state.selection.from).toBe(6))
    expect(editor().isFocused).toBe(true)
  })

  test.each([[true, false], [false, true]])('swapping the editors never puts both in the page at once (disabled %s → %s)', async (from, to) => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: from })
    const counts: number[] = []
    const observer = new MutationObserver(() => counts.push(document.querySelectorAll('.ProseMirror').length))
    observer.observe(document.body, { childList: true, subtree: true })

    await wrapper.setProps({ disabled: to })
    await vi.waitFor(() => expect([editor().isEditable, isShared(editor())]).toEqual([!to, !to]))
    await wait(20)
    observer.disconnect()

    expect(counts.length).toBeGreaterThan(0)
    expect(Math.max(...counts)).toBe(1)
  })

  test('the shared editor still has the bubble and floating menus', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })

    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await nextTick()

    const keys = editor().state.plugins.map(plugin => (plugin as unknown as { key: string }).key)
    expect(keys.filter(key => /^(bubbleMenu|floatingMenu)\$/.test(key)).map(key => key.replace(/\$.*/, '')).sort()).toEqual(['bubbleMenu', 'floatingMenu'])
  })

  test('focus moved elsewhere while the shared editor is being created, as F6 to the manager bar, is not taken back', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    const component = wrapper.element as HTMLElement
    component.setAttribute('tabindex', '0')
    const bar = document.body.appendChild(document.createElement('button'))
    server.latency.ms = 40

    component.focus()
    await wrapper.setProps({ disabled: false })
    bar.focus()
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await wait(50)

    expect(document.activeElement).toBe(bar)
    expect(editor().isFocused).toBe(false)
  })

  test('focus moved just as the shared editor is built is not taken back when it is ready', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    const bar = document.body.appendChild(document.createElement('button'))
    server.latency.ms = 40

    await wrapper.setProps({ disabled: false })
    server.providers(textRoom(LIVE))[0]!.on('synced', () => bar.focus())
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await wait(50)

    expect(document.activeElement).toBe(bar)
  })

  test('a menu opened after selecting keeps focus when the editor becomes editable, so it stays open', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    document.getSelection()!.collapse(editor().view.dom.querySelector('p')!.firstChild!, 5)
    const menu = document.body.appendChild(document.createElement('button'))
    server.latency.ms = 40

    await wrapper.setProps({ disabled: false })
    menu.focus()
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await wait(20)

    expect(document.activeElement).toBe(menu)
    expect(editor().isFocused).toBe(false)
  })

  async function clickedInto(points: { start: { x: number, y: number }, end?: { x: number, y: number } }, offsets: Record<number, number>) {
    const { replayEditClick } = await import('#cwa/admin/editing/edit-on-click')
    const on = await mountEditor('<p>Hello there</p>', { disabled: true })
    window.getSelection()!.removeAllRanges()
    const text = () => on.editor().view.dom.querySelector('p')!
    const replay = replayEditClick({ replayClick: dispatch => dispatch() }, points, {
      elementFromPoint: () => text(),
      rectOf: () => ({ left: 0, top: 0, width: 10, height: 10 }),
      caretFromPoint: x => ({ node: text().firstChild!, offset: offsets[x]! }),
      frame: () => wait(16).then(() => {}),
    })
    await on.wrapper.setProps({ disabled: false })
    await replay
    await vi.waitFor(() => expect(isShared(on.editor())).toBe(true))
    return on
  }

  test('the read-only text opts in to edit on click', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })

    const opted = wrapper.find('[data-cwa-edit-on-click]')
    expect(opted.element.contains(editor().view.dom)).toBe(true)
  })

  test('selecting with one click puts the caret at the clicked point in the shared editor', async () => {
    const { editor } = await clickedInto({ start: { x: 40, y: 8 } }, { 40: 5 })

    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    expect([editor().state.selection.anchor, editor().state.selection.head]).toEqual([6, 6])
  })

  test('selecting with a drag selects the dragged range in the shared editor', async () => {
    const { editor } = await clickedInto({ start: { x: 70, y: 8 }, end: { x: 20, y: 8 } }, { 70: 7, 20: 2 })

    await vi.waitFor(() => expect([editor().state.selection.from, editor().state.selection.to]).toEqual([3, 8]))
  })
})

describe('CwaTipTapEditor: keys pressed before the shared text arrives', () => {
  async function selecting(html = '<p>Hello there</p>', offset = 5, latency = 40) {
    const on = await mountEditor(html, { disabled: true })
    const box = on.wrapper.element as HTMLElement
    box.setAttribute('tabindex', '0')
    box.focus()
    document.getSelection()!.collapse(on.editor().view.dom.querySelector('p:last-of-type')!.firstChild!, offset)
    server.latency.ms = latency
    await on.wrapper.setProps({ disabled: false })
    const ready = () => vi.waitFor(() => expect([isShared(on.editor()), on.editor().isInitialized, on.editor().isFocused]).toEqual([true, true, true]))
    return { ...on, ready }
  }

  function press(key: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    document.activeElement!.dispatchEvent(event)
    return event
  }

  test('letters are typed once, in order, where the text was clicked, into the shared text, and an early space never scrolls the page', async () => {
    const { editor, ready } = await selecting()

    const pressed = [' ', 'm', 'y'].map(key => press(key))
    await ready()

    expect(pressed.every(event => event.defaultPrevented)).toBe(true)
    expect(editor().getHTML()).toBe('<p>Hello my there</p>')
    await vi.waitFor(() => expect(server.serverText(textRoom(LIVE))).toBe('<paragraph>Hello my there</paragraph>'))
    expect(editor().state.selection.from).toBe(9)
  })

  test('once the shared editor is ready, keys are its own again', async () => {
    const { editor, ready } = await selecting()
    press('!')
    await ready()

    expect(press('?').defaultPrevented).toBe(false)
    expect(editor().getHTML()).toBe('<p>Hello! there</p>')
  })

  test.each([
    ['Enter splits the paragraph', '<p>Hello there</p>', 5, ['Enter', 'x'], '<p>Hello</p><p>x there</p>'],
    ['Backspace deletes the character before the caret', '<p>Hello there</p>', 5, ['Backspace', 'x'], '<p>Hellx there</p>'],
    ['after a shortcut, nothing more is typed', '<p>Hello there</p>', 5, ['a', ['b', { metaKey: true }], 'c'], '<p>Helloa there</p>'],
  ] as [string, string, number, (string | [string, KeyboardEventInit])[], string][])('%s', async (_, html, offset, keys, expected) => {
    const { editor, ready } = await selecting(html, offset)

    keys.forEach(key => typeof key === 'string' ? press(key) : press(...key))
    await ready()

    expect(editor().getHTML()).toBe(expected)
  })

  test('a key held down is typed once, so the Enter that selected the component never adds lines', async () => {
    const { editor, ready } = await selecting()

    press('x')
    press('x', { repeat: true })
    await ready()

    expect(editor().getHTML()).toBe('<p>Hellox there</p>')
  })

  test('after moving to another field, its keys are its own and nothing is typed here', async () => {
    const { editor } = await selecting()
    const other = document.body.appendChild(document.createElement('input'))

    press('x')
    other.focus()
    const there = press('y')
    await vi.waitFor(() => expect([isShared(editor()), editor().isInitialized]).toEqual([true, true]))

    expect(there.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(other)
    expect(editor().getHTML()).toBe('<p>Hello there</p>')
  })

  test('after deselecting, keys are the page\'s again and nothing is typed', async () => {
    const { wrapper, editor, writes } = await selecting()

    press('x')
    await wrapper.setProps({ disabled: true })
    await wait(10)
    const after = press('y')
    await wait(100)

    expect(after.defaultPrevented).toBe(false)
    expect(editor().getHTML()).toBe('<p>Hello there</p>')
    expect([writes, server.serverText(textRoom(LIVE))]).toEqual([[], '<paragraph>Hello there</paragraph>'])
  })
})

describe('CwaTipTapEditor: while an earlier version is viewed', () => {
  async function viewing() {
    const on = await mountEditor('<p>Hello</p>')
    await vi.waitFor(() => expect(isShared(on.editor())).toBe(true))
    on.viewed.value = OLD
    on.readOnly.value = true
    await vi.waitFor(() => expect([on.editor().getHTML(), on.editor().isEditable]).toEqual([OLD, false]))
    return on
  }

  test('the old text is shown read-only, holds no shared text and never reaches it or the model', async () => {
    const on = await viewing()
    on.editor().commands.insertContentAt(1, 'x')
    await wait(20)

    expect(server.open()).toEqual([])
    expect([on.writes, server.serverText(textRoom(LIVE))]).toEqual([[], '<paragraph>Hello</paragraph>'])
  })

  test('going back shows the shared text again, and leaves the focus where it was, so a phone keeps its keyboard closed', async () => {
    const on = await viewing()

    on.viewed.value = undefined
    on.readOnly.value = false
    await vi.waitFor(() => expect([isShared(on.editor()), on.editor().getHTML()]).toEqual([true, '<p>Hello</p>']))
    await wait(50)

    expect(document.activeElement).toBe(document.body)
    expect(on.writes).toEqual([])
  })
})

describe('CwaTipTapEditor: two people in one text', () => {
  test('undo takes back only this person\'s typing, never the other\'s', async () => {
    const first = await mountEditor('<p>Hello</p>', { tab: 'first' })
    const second = await mountEditor('<p>Hello</p>', { tab: 'second' })
    await vi.waitFor(() => expect([isShared(first.editor()), isShared(second.editor())]).toEqual([true, true]))
    first.editor().commands.insertContentAt(6, ' mine')
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Hello mine</p>'))
    second.editor().commands.insertContentAt(1, 'Theirs: ')
    await vi.waitFor(() => expect(first.editor().getHTML()).toBe('<p>Theirs: Hello mine</p>'))

    first.editor().commands.undo()

    expect(first.editor().getHTML()).toBe('<p>Theirs: Hello</p>')
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Theirs: Hello</p>'))
  })
})

describe('CwaTipTapEditor: another window\'s caret', () => {
  async function withCaretOf(userId: string) {
    presence.value = []
    const mine = await mountEditor('<p>Hello there</p>')
    await vi.waitFor(() => expect(isShared(mine.editor())).toBe(true))
    const provider = server.providers(textRoom(LIVE))[0]!
    const theirs = new Awareness(new Y.Doc())
    const at = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(provider.document.getXmlFragment(FIELD), 0))
    theirs.setLocalState({ user: { userId, color: '#a8a29e' }, cursor: { anchor: at, head: at } })
    applyAwarenessUpdate(provider.awareness, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'test')
    return { mine, provider, labels: () => [...document.querySelectorAll('.cwa-tiptap-caret-label')].map(label => label.textContent) }
  }

  afterEach(() => {
    presence.value = []
  })

  test('this window sends only its person\'s id and colour, never a name', async () => {
    const { provider } = await withCaretOf('/users/sam')

    const { name, ...rest } = provider.awareness.getLocalState()?.user ?? {}

    expect([name ?? undefined, rest]).toEqual([undefined, { userId: '/users/me', color: '#a8a29e' }])
  })

  test('is named as this window\'s presence knows the person, also when presence arrives after the caret', async () => {
    const { labels } = await withCaretOf('/users/sam')
    await vi.waitFor(() => expect(labels()).toEqual(['Someone']))

    presence.value = [{ clientId: 'sam', user: { id: '/users/sam' }, name: 'Sam', state: 'editing', expiresAt: Date.now() + 60_000, colour: '#c084fc', isSelf: false, idle: false }]

    await vi.waitFor(() => expect(labels()).toEqual(['Sam']))
  })

  test('the same person\'s other window is named as yours', async () => {
    const { labels } = await withCaretOf('/users/me')

    await vi.waitFor(() => expect(labels()).toEqual(['You (other window)']))
  })
})

describe('CwaTipTapEditor: a draft and its published version', () => {
  async function versionsOf(selected: string, tab = 'me') {
    const stored = reactive<Record<string, string | null>>({ [LIVE]: '<p>Live</p>', [DRAFT]: '<p>Draft</p>' })
    const iri = ref(selected)
    const writes: [string, string | null | undefined][] = []
    const model = resourceModel(null)
    model.field.model = computed<string | null | undefined>({ get: () => stored[iri.value] ?? null, set: (value) => {
      writes.push([iri.value, value])
      stored[iri.value] = value ?? null
    } })
    server.seeds[textRoom(LIVE)] ??= '<p>Live</p>'
    server.seeds[textRoom(DRAFT)] ??= '<p>Draft</p>'
    server.inTab(tab)
    current.cwa = cwaFor(at => stored[at], { published: () => LIVE, draft: () => DRAFT })
    const wrapper = mount(CwaTipTapEditor, { props: { model: model.field as any, iri: selected, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    const editor = () => editorOf(wrapper)!
    await vi.waitFor(() => expect([editor()?.isEditable, editor()?.isInitialized]).toEqual([true, true]), { timeout: 4000 })
    return { stored, writes, wrapper, editor }
  }

  test('one person on the draft and one on the published version at once each hold the text of their own version, and never share one', async () => {
    const draft = await versionsOf(DRAFT, 'drafting')
    const live = await versionsOf(LIVE, 'publishing')
    await vi.waitFor(() => expect([isShared(draft.editor()), isShared(live.editor())]).toEqual([true, true]))

    draft.editor().commands.insertContentAt(6, ' drafted')
    live.editor().commands.insertContentAt(5, ' typed')
    await wait(50)

    expect([draft.editor().getHTML(), live.editor().getHTML()]).toEqual(['<p>Draft drafted</p>', '<p>Live typed</p>'])
    expect([server.serverText(textRoom(DRAFT)), server.serverText(textRoom(LIVE))]).toEqual(['<paragraph>Draft drafted</paragraph>', '<paragraph>Live typed</paragraph>'])
    expect([draft.writes, live.writes]).toEqual([[], []])
  })

  test('the page moving the window off its draft, as when the draft was published elsewhere, tells the text\'s server, as the protocol\'s refresh hint', async () => {
    const draft = await versionsOf(DRAFT)
    await vi.waitFor(() => expect(isShared(draft.editor())).toBe(true))

    await draft.wrapper.setProps({ iri: LIVE })

    expect(server.heard(textRoom(DRAFT)).filter(({ type }) => type === 'refresh')).toEqual([{ type: 'refresh' }])
  })

  test('two people on the same draft share one text', async () => {
    const first = await versionsOf(DRAFT, 'first')
    const second = await versionsOf(DRAFT, 'second')
    await vi.waitFor(() => expect([isShared(first.editor()), isShared(second.editor())]).toEqual([true, true]))

    first.editor().commands.insertContentAt(6, ' both')

    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Draft both</p>'))
  })
})

describe('CwaTipTapEditor: the field\'s saved state while the site\'s server saves', () => {
  async function connected(html = '<p>Hello</p>', iri = LIVE) {
    const on = await mountEditor(html, { iri })
    await vi.waitFor(() => expect(isShared(on.editor())).toBe(true))
    const told = (message: object) => server.providers(textRoom(iri)).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) }))
    return { ...on, told }
  }

  test('is pending from the first change the server has not confirmed, once, then saving and saved with the API\'s answer', async () => {
    const { editor, told } = await connected()
    editor().commands.insertContentAt(6, ' a')
    editor().commands.insertContentAt(8, 'b')

    told({ saving: true })
    told({ saved: { '@id': LIVE, 'html': '<p>Hello ab</p>' } })
    editor().commands.insertContentAt(9, 'c')

    expect(saver.calls).toEqual([['pending', 'html'], ['saving'], ['saved', { '@id': LIVE, 'html': '<p>Hello ab</p>' }], ['pending', 'html']])
  })

  test('another window joining makes nothing pending, and typing arriving from elsewhere marks each window pending', async () => {
    const first = await connected()
    await mountEditor('<p>Hello</p>', { tab: 'other' })
    await wait(20)
    const joined = [...saver.calls]

    server.typeElsewhere(textRoom(LIVE), 'x')
    await vi.waitFor(() => expect(first.editor().getText()).toContain('x'))

    expect([joined, saver.calls]).toEqual([[], [['pending', 'html'], ['pending', 'html']]])
  })

  test('a change to the stored field the window did not make tells the text\'s server, as the protocol\'s refresh hint', async () => {
    const { stored } = await connected()
    const [provider] = server.providers(textRoom(LIVE))
    provider!.stateless.length = 0

    stored.value = '<p>Written by the API</p>'
    await nextTick()

    expect([server.heard(textRoom(LIVE)).filter(({ type }) => type === 'refresh'), provider!.stateless.includes('refresh')]).toEqual([[{ type: 'refresh' }], false])
  })

  test('a failure is reported with a retry that asks the server to save again', async () => {
    const { editor, told } = await connected()
    editor().commands.insertContentAt(6, ' a')

    told({ failed: 503 })
    expect(saver.calls.at(-1)).toEqual(['failed', expect.stringContaining('503')])
    const [provider] = server.providers(textRoom(LIVE))
    provider!.stateless.length = 0

    saver.retry!()

    expect(provider!.stateless).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)])
  })

  test('flush asks the server to save now and resolves with the API\'s resource', async () => {
    const { editor } = await connected()
    server.answer.stateless = (provider, payload) => answerFlush(provider, payload, { saved: { '@id': LIVE, 'html': '<p>Hello a</p>' } })
    editor().commands.insertContentAt(6, ' a')

    expect(await saver.flush!()).toEqual({ '@id': LIVE, 'html': '<p>Hello a</p>' })
  })

  test('flush asks the server even with nothing known to be waiting, so a key typed during a save is never left behind, and answers with the item the server stored', async () => {
    await connected()
    const [provider] = server.providers(textRoom(LIVE))

    expect(await saver.flush!()).toEqual({ '@id': LIVE, 'html': '<p>Hello</p>', '_metadata': { version: 1 } })
    expect(provider!.stateless).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)])
  })

  test('flush resolves false when the server cannot save', async () => {
    const { editor } = await connected()
    server.answer.stateless = (provider, payload) => answerFlush(provider, payload, { failed: 500 })
    editor().commands.insertContentAt(6, ' a')

    expect(await saver.flush!()).toBe(false)
  })

  test('flush resolves false within ten seconds when the server never answers', async () => {
    const { editor } = await connected()
    server.answer.stateless = () => false
    editor().commands.insertContentAt(6, ' a')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const flushed = saver.flush!()
    vi.advanceTimersByTime(10_000)

    expect(await flushed).toBe(false)
  })

  test('the saver names the IRI the server saves to, and moves to the draft the server\'s first save made', async () => {
    const { told } = await connected()
    expect(saver.iri!()).toBe(LIVE)

    told({ saved: { '@id': DRAFT, 'html': '<p>Hello a</p>' } })

    expect(saver.iri!()).toBe(DRAFT)
  })

  test('the editor whose own save made the draft keeps its shared text and saver on that draft once the draft is stored', async () => {
    const { editor, told } = await connected()
    const named: (string | undefined)[] = []
    const stop = watch(() => saver.iri!(), iri => named.push(iri), { flush: 'sync' })
    editor().commands.insertContentAt(6, ' a')

    told({ saving: true })
    told({ saved: { '@id': DRAFT, 'html': '<p>Hello a</p>' } })
    drafted.value = { [LIVE]: DRAFT }
    await nextTick()
    stop()

    expect(named).toEqual([DRAFT])
    expect([isShared(editor()), editor().isEditable, server.open().length]).toEqual([true, true, 1])
  })

  test('the saver moves back to the published version when a later save lands there, as after the draft is published', async () => {
    const { told } = await connected()
    told({ saved: { '@id': DRAFT, 'html': '<p>Hello a</p>' } })

    told({ saved: { '@id': LIVE, 'html': '<p>Hello a</p>' } })

    expect(saver.iri!()).toBe(LIVE)
  })

  test('an editor saving through the model names no IRI to the saver', async () => {
    await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })

    expect(saver.iri!()).toBeUndefined()
  })

  test('sign-out, heard through useCwaEvents().on, closes the connection and leaves the text read-only', async () => {
    const { editor } = await connected()

    events.tell('cwa:auth:signed-out', undefined)

    await vi.waitFor(() => expect([server.open(), isShared(editor()), editor().isEditable]).toEqual([[], false, false]))
    expect(saver.iri!()).toBeUndefined()
  })

  test.each([
    ['closes the connection as forbidden', (provider: { emit: (event: string, payload?: unknown) => void }) => provider.emit('close', { event: { code: 4403, reason: 'Forbidden' } })],
    ['refuses the connection', (provider: { emit: (event: string, payload?: unknown) => void }) => provider.emit('authenticationFailed', { reason: 'Refused' })],
  ])('when the site\'s server %s, the text goes read-only, says it may no longer be edited, and the saver keeps its place', async (_how, refuse) => {
    const { editor } = await connected()

    server.providers(textRoom(LIVE)).forEach(refuse)

    await vi.waitFor(() => expect([isShared(editor()), editor().isEditable, saver.calls.at(-1), saver.iri!()]).toEqual([false, false, ['failed', 'You can no longer edit this text. Sign in again to go on.'], LIVE]))
  })

  test('a window joining during a lock waits for the unlock: nothing is built on the room until the relay lets it join', async () => {
    await connected()
    server.holdJoins(textRoom(LIVE))
    server.inTab('other')
    const other = mount(CwaTipTapEditor, { props: { model: resourceModel('<p>Hello</p>').field as any, iri: LIVE, field: 'html' }, attachTo: document.body })
    mounted.push(other)
    await wait(50)
    const waiting = isShared(editorOf(other)!)

    server.releaseJoins(textRoom(LIVE))

    await vi.waitFor(() => expect([waiting, isShared(editorOf(other)!), editorOf(other)!.isEditable]).toEqual([false, true, true]))
  })

  test('a connection closed for any other reason leaves the text editable', async () => {
    const { editor } = await connected()

    server.providers(textRoom(LIVE)).forEach(provider => provider.emit('close', { event: { code: 1006, reason: '' } }))
    await new Promise(resolve => setTimeout(resolve, 50))

    expect([isShared(editor()), editor().isEditable]).toEqual([true, true])
  })

  test('signing in again after the server refused the text joins it again', async () => {
    const { editor } = await connected()
    server.providers(textRoom(LIVE)).forEach(provider => provider.emit('authenticationFailed', { reason: 'Refused' }))
    await vi.waitFor(() => expect(editor().isEditable).toBe(false))

    events.tell('cwa:auth:signed-in', { user: {} as never, method: 'password' })

    await vi.waitFor(() => expect([isShared(editor()), editor().isEditable]).toEqual([true, true]))
  })

  test('sign-in, heard through useCwaEvents().on, rejoins the text, and an unmounted editor hears neither', async () => {
    const { editor, wrapper } = await connected()
    events.tell('cwa:auth:signed-out', undefined)
    await vi.waitFor(() => expect(isShared(editor())).toBe(false))

    events.tell('cwa:auth:signed-in', { user: {} as never, method: 'password' })

    await vi.waitFor(() => expect([isShared(editor()), editor().isEditable]).toEqual([true, true]))
    wrapper.unmount()
    mounted.splice(mounted.indexOf(wrapper), 1)
    expect([events.listens('cwa:auth:signed-in'), events.listens('cwa:auth:signed-out')]).toEqual([false, false])
  })
})

describe('CwaTipTapEditor: a lock, its unlock and the conflict message', () => {
  const NEXT = `${LIVE}#html@1`

  async function locked(html = '<p>Hello</p>') {
    const on = await mountEditor(html)
    await vi.waitFor(() => expect(isShared(on.editor())).toBe(true))
    const base = server.save(textRoom(LIVE))
    const lock = async () => {
      server.lock(textRoom(LIVE))
      await vi.waitFor(() => expect(server.heard(textRoom(LIVE)).some(heard => heard.type === 'locked')).toBe(true))
    }
    const unlock = (to: string, notice?: string, from = base) => {
      server.seedRoom(NEXT, textRoom(LIVE), to)
      server.unlock(textRoom(LIVE), { opId: 'op-1', epoch: 1, base: from, ...notice && { notice } })
    }
    const buttons = () => on.wrapper.findAll('.cwa-tiptap-conflict-button').map(button => button.text())
    return { ...on, base, lock, unlock, buttons }
  }

  test('an unlock into a new room with nothing lost rebuilds on it, keeps the focus, puts held keys in at the caret mapped across the change, and shows its notice', async () => {
    const { editor, wrapper, lock, unlock } = await locked()
    editor().commands.setTextSelection(4)
    editor().view.focus()
    await lock()
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))

    unlock('<p>Oh Hello</p>', 'Restored by Ann')
    await vi.waitFor(() => expect(editor().getText()).toBe('Oh Helxlo'))

    expect([server.open(), readOnly(editor()), editor().isFocused, wrapper.find('.cwa-tiptap-notice').text(), wrapper.find('.cwa-tiptap-conflict').exists()]).toEqual([[NEXT], false, true, 'Restored by Ann', false])
  })

  test('undo never reaches back past an operation, into the room before it', async () => {
    const { editor, lock, unlock } = await locked()
    editor().commands.insertContentAt(6, ' mine')
    const saved = server.save(textRoom(LIVE))
    await lock()

    server.typeElsewhere(textRoom(LIVE), ', theirs', 10)
    unlock('<p>Hello mine, theirs</p>', undefined, saved)
    await vi.waitFor(() => expect(editor().getText()).toBe('Hello mine, theirs'))
    await wait(20)
    editor().commands.undo()

    expect([server.open(), editor().getText()]).toEqual([[NEXT], 'Hello mine, theirs'])
  })

  test('typing the server never saved, then an unlock into a new room, shows the conflict message with the module\'s buttons, read-only', async () => {
    const { editor, wrapper, lock, unlock, buttons } = await locked()
    editor().commands.insertContentAt(6, ' mine')
    await lock()

    unlock('<p>Theirs</p>', 'Restored by Ann')
    await vi.waitFor(() => expect(wrapper.find('.cwa-tiptap-conflict').exists()).toBe(true))

    expect([wrapper.find('.cwa-tiptap-conflict-text').text(), buttons(), readOnly(editor())]).toEqual(['This text was changed (Restored by Ann) before your last edits were saved.', ['Keep mine', 'Use theirs', 'Copy'], true])
  })

  test('Use theirs closes the message and leaves the new room\'s text, editable, with nothing sent', async () => {
    const { editor, wrapper, lock, unlock } = await locked()
    editor().commands.insertContentAt(6, ' mine')
    await lock()
    unlock('<p>Theirs</p>')
    await vi.waitFor(() => expect(wrapper.find('.cwa-tiptap-conflict').exists()).toBe(true))

    await wrapper.findAll('.cwa-tiptap-conflict-button')[1]!.trigger('click')
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))

    expect([editor().getText(), wrapper.find('.cwa-tiptap-conflict').exists(), server.heard(NEXT)]).toEqual(['Theirs', false, []])
  })

  test('Keep mine asks the server to put this window\'s text back, and stays read-only until it answers', async () => {
    const { editor, wrapper, lock, unlock } = await locked()
    editor().commands.insertContentAt(6, ' mine')
    await lock()
    unlock('<p>Theirs</p>')
    await vi.waitFor(() => expect(wrapper.find('.cwa-tiptap-conflict').exists()).toBe(true))

    await wrapper.findAll('.cwa-tiptap-conflict-button')[0]!.trigger('click')
    await vi.waitFor(() => expect(server.heard(NEXT).some(heard => heard.type === 'start')).toBe(true))
    const start = server.heard(NEXT).find(heard => heard.type === 'start') as { op: { kind: string, room: string } }

    expect([start.op.kind, start.op.room, wrapper.find('.cwa-tiptap-conflict').exists(), readOnly(editor())]).toEqual(['keep', `${location.host}${NEXT}`, false, true])
  })

  test('Copy only, once the server refused this window with typing it never saved', async () => {
    const { editor, wrapper, buttons } = await locked()
    editor().commands.insertContentAt(6, ' mine')

    server.refuse(textRoom(LIVE))
    await vi.waitFor(() => expect(wrapper.find('.cwa-tiptap-conflict').exists()).toBe(true))

    expect([buttons(), editor().isEditable]).toEqual([['Copy'], false])
  })

  test('a text that ended is read-only with its message, and offers Reload after 10 seconds', async () => {
    const { editor, wrapper } = await locked()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    server.endText(textRoom(LIVE))
    await vi.advanceTimersByTimeAsync(10_000 - 1)
    const early = [readOnly(editor()), wrapper.find('.cwa-tiptap-held').exists(), wrapper.find('.cwa-tiptap-held button').exists()]
    await vi.advanceTimersByTimeAsync(1)

    expect([early, wrapper.find('.cwa-tiptap-held button').text()]).toEqual([[true, true, false], 'Reload'])
  })

  test('moved to a room whose join is never answered, the field stays read-only and says the server can\'t be reached, with Reload', async () => {
    const { editor, wrapper, unlock } = await locked()
    server.dropJoins(NEXT, 2)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    unlock('<p>Oh Hello</p>')
    await vi.advanceTimersByTimeAsync(2 * JOIN_MS)

    expect([readOnly(editor()), wrapper.find('.cwa-tiptap-held').text().replace(/\s+/g, ' ')]).toEqual([true, `${UNREACHABLE_MESSAGE} Reload`])
  })

  test('a lock unanswered for 2 seconds shows a loader, and for 8 seconds says it is waiting for the server, with typed keys still held', async () => {
    const { editor, wrapper } = await locked()
    editor().commands.setTextSelection(6)
    editor().view.focus()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    server.lock(textRoom(LIVE))
    await vi.advanceTimersByTimeAsync(0)
    const sent = server.heard(textRoom(LIVE)).map(heard => heard.type)
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))

    await vi.advanceTimersByTimeAsync(1999)
    const before = wrapper.find('.cwa-tiptap-loader').exists()
    await vi.advanceTimersByTimeAsync(1)
    const loader = [wrapper.find('.cwa-tiptap-loader').exists(), wrapper.find('.cwa-tiptap-waiting').text()]
    await vi.advanceTimersByTimeAsync(6000)
    const waiting = wrapper.find('.cwa-tiptap-waiting').text()
    vi.useRealTimers()
    server.unlock(textRoom(LIVE), { opId: 'op-1', epoch: 0, base: server.save(textRoom(LIVE)) })
    await vi.waitFor(() => expect(editor().getText()).toBe('Hellox'))

    expect([sent, before, loader, waiting]).toEqual([['locked'], false, [true, ''], 'Waiting for the server…'])
  })
})
