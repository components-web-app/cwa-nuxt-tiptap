import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, nextTick, ref, toValue } from 'vue'
import type { MaybeRefOrGetter } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { Editor } from '@tiptap/core'
import type { useCwaFieldSaver, useCwaRealtime } from '#imports'
import type { CwaFieldSaver, CwaFieldSaverOptions } from '#cwa/composables/cwa-field-saver'
import type { RealtimePeer } from '#cwa/composables/cwa-realtime'
import { useRuntimeConfig } from '#imports'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import { NEW_RESOURCE_IRI } from '#cwa/storage/stores/resources/state'
import { CwaUiLinkPopover } from '#components'
import { CwaEvents } from '#cwa/events/cwa-events'
import { CWA_EVENTS } from '#cwa/events/event-map'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import type { CwaTipTapConfig } from './config'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { closeTabSocket } from '../co-editing/socket'
import { REFUSED_MESSAGE } from '../co-editing/text-session'
import { axe } from '../../../test/utils/axe'
import { FRAGMENT, editorSessions as sessions } from '../../../test/utils/editor-session'
import { LIVE, TEXT, editorOf, endOf, isShared, pageOf, pressKey as press, resourceModel, unmountAll, wait } from '../../../test/utils/editor-field'

const siteConfigs = vi.hoisted(() => [] as CwaTipTapConfig[])
vi.mock('#build/cwa-tiptap-config', () => ({ default: siteConfigs }))
vi.mock('../co-editing/text-session', async original => ({ ...await original<typeof import('../co-editing/text-session')>(), useTextSession: (await import('../../../test/utils/editor-session')).editorSessions.useTextSession }))
vi.mock('../co-editing/socket', async original => ({ ...await original<typeof import('../co-editing/socket')>(), closeTabSocket: vi.fn() }))

const saver = vi.hoisted(() => ({ calls: [] as unknown[][], iri: undefined as undefined | (() => string | undefined), flush: undefined as undefined | (() => Promise<unknown>) }))
mockNuxtImport<typeof useCwaFieldSaver>('useCwaFieldSaver', () => {
  return (iri: MaybeRefOrGetter<string | undefined>, field: string, options: CwaFieldSaverOptions) => {
    saver.iri = () => toValue(iri)
    saver.flush = options.flush
    return {
      pending: () => saver.calls.push(['pending', field]),
      saving: () => saver.calls.push(['saving']),
      saved: (resource?: unknown) => saver.calls.push(['saved', resource]),
      failed: (message: string) => saver.calls.push(['failed', message]),
      conflict: () => saver.calls.push(['conflict']),
      resolved: () => saver.calls.push(['resolved']),
      remoteChange: computed(() => undefined),
    } as CwaFieldSaver
  }
})

const OLD = '<p>An old version</p>'
const current = vi.hoisted(() => ({ cwa: undefined as unknown }))
const events = new CwaEvents(CWA_EVENTS)
mockNuxtImport('useCwa', () => () => current.cwa)
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => presence.value), send: () => true, on: () => () => {} }))

const presence = ref<RealtimePeer[]>([])
const mounted: VueWrapper[] = []

async function mountEditor(html: string | null = '<p>Hello there</p>', options: { iri?: string, disabled?: boolean, props?: Record<string, unknown> } = {}) {
  const model = resourceModel(html)
  const iri = options.iri ?? LIVE
  sessions.seeds[TEXT] ??= html
  const page = pageOf(events, () => model.viewed.value ?? model.stored.value)
  current.cwa = page.cwa
  const wrapper = mount(CwaTipTapEditor, { props: { model: model.field as any, iri, field: 'html', disabled: options.disabled, ...options.props }, attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => editorOf(wrapper)!
  await vi.waitFor(() => expect([editor()?.isEditable, editor()?.isInitialized]).toEqual([!options.disabled, true]), { timeout: 4000 })
  return { ...model, ...page, wrapper, editor, session: sessions.last() }
}

afterEach(() => {
  vi.useRealTimers()
  saver.calls = []
  siteConfigs.length = 0
  presence.value = []
  unmountAll(mounted)
  sessions.reset()
  document.body.innerHTML = ''
})

describe('CwaTipTapEditor: the field on the page', () => {
  test('the bar\'s Edit on page finds it only while it is editable, and opening it focuses it with the caret at the end', async () => {
    const { findInlineEditor, openInlineEditor } = await import('#cwa/admin/editing/inline-editors')
    const disabled = await mountEditor('<p>Hello</p>', { disabled: true })
    expect(findInlineEditor(disabled.cwa as never, { iri: () => LIVE, field: 'html' })).toBeUndefined()
    disabled.wrapper.unmount()

    const { editor, cwa } = await mountEditor('<p>Hello</p>')
    expect(isShared(editor())).toBe(true)
    const found = findInlineEditor(cwa as never, { iri: () => LIVE, field: 'html' })!
    expect(found.element()).toBe(editor().view.dom)

    openInlineEditor(found)
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    expect(editor().state.selection.from).toBe(endOf(editor()))
  })

  test('a line at the end stays when Edit on page puts the cursor after it', async () => {
    const { findInlineEditor, openInlineEditor } = await import('#cwa/admin/editing/inline-editors')
    const { editor, cwa } = await mountEditor('<p>Hello</p><hr>')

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
    sessions.seeds[TEXT] = '<p>Hello there</p>'
    current.cwa = pageOf(events, () => model.stored.value).cwa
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
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      button.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
  })
})

describe('CwaTipTapEditor: stored HTML as it comes and goes', () => {
  test.each([
    ['a heading\'s id, so a #pricing link still reaches it', '<h2 id="pricing">Pricing</h2><p>Hello</p>', '<h2 id="pricing">Pricing</h2><p>Hello</p>'],
    ['spaces typed in a row, shown with pre-wrap', '<p>Hello  there</p>', '<p>Hello  there</p>'],
    ['no empty paragraphs between blocks written on separate lines', '<p>One</p>\n    <p>Two</p>', '<p>One</p><p>Two</p>'],
    ['a new-tab link\'s rel as the API stores it', '<p><a target="_blank" rel="noopener noreferrer" href="/a">Hi</a></p>', '<p><a target="_blank" rel="noopener noreferrer" href="/a">Hi</a></p>'],
    ['the class and title the API stored', '<h2 class="t" title="T">H</h2><p class="lead" title="P"><em class="e" title="E">Hi</em></p>', '<h2 class="t" title="T">H</h2><p class="lead" title="P"><em class="e" title="E">Hi</em></p>'],
  ])('keeps %s, read-only and shared, writing nothing', async (_, html, shown) => {
    const readOnly = await mountEditor(html, { disabled: true })
    expect(readOnly.editor().getHTML()).toBe(shown)
    readOnly.wrapper.unmount()

    const { editor, writes } = await mountEditor(html)
    await wait(20)

    expect([isShared(editor()), editor().getHTML(), writes]).toEqual([true, shown, []])
  })

  test('joins its shared text under the site\'s base URL, named by the published version and the field', async () => {
    const app = useRuntimeConfig().app
    const base = app.baseURL
    app.baseURL = '/sub/'
    onTestFinished(() => {
      app.baseURL = base
    })
    const { session } = await mountEditor('<p>Hello</p>')

    expect([session.deps.baseURL, session.deps.name()]).toEqual(['/sub/', TEXT])
  })

  test('typing in a shared text never writes the field\'s model, so the module never holds it as unsent', async () => {
    const { editor, writes } = await mountEditor('<p>Hello</p>')

    editor().commands.insertContentAt(6, ' world')
    await wait(20)

    expect([writes, sessions.text(TEXT)]).toEqual([[], 'Hello world'])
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

  test('the class and title the API stored are saved with what is typed, and a paste brings none in', async () => {
    const { editor, stored } = await mountEditor('<p class="lead" title="P">Hello <a class="l" href="/a" title="L">there</a></p>', { iri: NEW_RESOURCE_IRI })

    editor().commands.insertContentAt(6, ' world')
    const typed = stored.value
    editor().commands.setTextSelection(endOf(editor()))
    editor().view.pasteHTML('<p class="x" title="X"><strong class="s" title="S">Pasted</strong></p>')

    expect([typed, stored.value]).toEqual([
      '<p class="lead" title="P">Hello world <a class="l" href="/a" title="L">there</a></p>',
      '<p class="lead" title="P">Hello world <a class="l" href="/a" title="L">there</a><strong>Pasted</strong></p>',
    ])
  })

  test('a component not added yet is edited on its own, through the field\'s model, with no shared text', async () => {
    const { editor, stored } = await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })
    await wait(50)

    editor().commands.insertContentAt(6, ' world')

    expect([stored.value, isShared(editor()), sessions.open()]).toEqual(['<p>Hello world</p>', false, []])
  })

  test('a component not added yet joins its shared text once it is added', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })

    await wrapper.setProps({ iri: LIVE })

    await vi.waitFor(() => expect([isShared(editor()), editor().isEditable]).toEqual([true, true]))
    expect(sessions.open()).toEqual([TEXT])
  })

  test('while deselected, the editor shows the HTML the page stores, as another admin saved it', async () => {
    const { editor, stored } = await mountEditor('<p>Hello</p>', { disabled: true })

    stored.value = '<p>Saved elsewhere</p>'
    await nextTick()

    expect(editor().getHTML()).toBe('<p>Saved elsewhere</p>')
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
    sessions.timing.joinMs = 40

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
    sessions.timing.joinMs = 40
    sessions.timing.beforeBuild = () => bar.focus()

    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await wait(50)

    expect(document.activeElement).toBe(bar)
  })

  test('a menu opened after selecting keeps focus when the editor becomes editable, so it stays open', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    document.getSelection()!.collapse(editor().view.dom.querySelector('p')!.firstChild!, 5)
    const menu = document.body.appendChild(document.createElement('button'))
    sessions.timing.joinMs = 40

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
    sessions.timing.joinMs = latency
    await on.wrapper.setProps({ disabled: false })
    const ready = () => vi.waitFor(() => expect([isShared(on.editor()), on.editor().isInitialized, on.editor().isFocused]).toEqual([true, true, true]))
    return { ...on, ready }
  }

  test('letters are typed once, in order, where the text was clicked, into the shared text, and an early space never scrolls the page', async () => {
    const { editor, ready } = await selecting()

    const pressed = [' ', 'm', 'y'].map(key => press(key))
    await ready()

    expect(pressed.every(event => event.defaultPrevented)).toBe(true)
    expect([editor().getHTML(), sessions.text(TEXT), editor().state.selection.from]).toEqual(['<p>Hello my there</p>', 'Hello my there', 9])
  })

  test('keys pressed before the shared text arrives wait with those pressed after it for the owner\'s hello, then go in once, in order, where the text was clicked', async () => {
    sessions.timing.helloMs = 120
    const { editor, ready } = await selecting()

    press('m')
    press('y')
    await ready()
    press('!')
    await vi.waitFor(() => expect(sessions.text(TEXT)).not.toBe('Hello there'))
    await wait(20)

    expect([editor().getHTML(), sessions.text(TEXT), editor().state.selection.from]).toEqual(['<p>Hellomy! there</p>', 'Hellomy! there', 9])
    sessions.last().lock()
    sessions.last().unlock()
    expect(editor().getHTML()).toBe('<p>Hellomy! there</p>')
  })

  test('a key pressed as the shared editor takes the focus, before it is ready, goes in once at the owner\'s hello', async () => {
    sessions.timing.helloMs = 120
    const { editor, ready } = await selecting()
    const pressOnFocus = (event: FocusEvent) => {
      if (isShared(editor()) && editor().view.dom.contains(event.target as Node)) {
        document.removeEventListener('focusin', pressOnFocus)
        press('z')
      }
    }
    document.addEventListener('focusin', pressOnFocus)

    press('m')
    await ready()
    await vi.waitFor(() => expect(sessions.text(TEXT)).not.toBe('Hello there'))
    await wait(20)

    expect([editor().getHTML(), sessions.text(TEXT)]).toEqual(['<p>Hellomz there</p>', 'Hellomz there'])
  })

  const onSharedFocus = (editor: () => Editor, run: () => void) => {
    const once = (event: FocusEvent) => {
      if (isShared(editor()) && editor().view.dom.contains(event.target as Node)) {
        document.removeEventListener('focusin', once)
        run()
      }
    }
    document.addEventListener('focusin', once)
  }

  test('keys pressed before the shared text arrives go in before one pressed as the shared editor takes the focus, when the owner\'s hello comes before it is ready', async () => {
    sessions.timing.helloMs = 60_000
    const { editor, ready, session: fake } = await selecting()
    onSharedFocus(editor, () => {
      press('z')
      fake.deps.ports.unlockInput(true)
    })

    press('m')
    await ready()
    await wait(20)

    expect([editor().getHTML(), sessions.text(TEXT)]).toEqual(['<p>Hellomz there</p>', 'Hellomz there'])
  })

  test('keys pressed before the shared text arrives are in the conflict message\'s text, which takes the focus, when the owner\'s hello shows one before the shared editor is ready', async () => {
    sessions.timing.helloMs = 60_000
    const { editor, session: fake } = await selecting()
    let text: string | undefined
    onSharedFocus(editor, () => fake.unlock({ conflict: (_, copy) => ({ text: text = fake.deps.ports.held(copy).text }) }))

    press('m')
    await vi.waitFor(() => expect([isShared(editor()), editor().isInitialized, document.activeElement?.className]).toEqual([true, true, 'cwa-tiptap-conflict']))
    await wait(20)

    expect([text, editor().getHTML()]).toEqual(['Hellom there', '<p>Hello there</p>'])
  })

  test('keys pressed before the shared text arrives are in the conflict message\'s text, at the click, when the owner\'s hello shows one', async () => {
    sessions.timing.helloMs = 60_000
    const { editor, ready, session: fake } = await selecting()

    press('m')
    press('y')
    await ready()
    press('!')
    await wait(20)
    let text: string | undefined
    fake.unlock({ conflict: (_, copy) => ({ text: text = fake.deps.ports.held(copy).text }) })

    expect([text, editor().getHTML()]).toEqual(['Hellomy! there', '<p>Hello there</p>'])
  })

  test('keys pressed before the shared text arrives go in once, where the text was clicked, when its join drops before the owner\'s hello and the rejoin\'s hello comes as the editor is rebuilt', async () => {
    sessions.timing.helloMs = 60_000
    const { editor, ready, session: fake } = await selecting()
    press('m')
    await ready()
    sessions.timing.afterBuild = () => fake.deps.ports.unlockInput(true)

    fake.drop()

    await vi.waitFor(() => expect([fake.builds.length, editor().isFocused]).toEqual([2, true]))
    expect([editor().getHTML(), sessions.text(TEXT), editor().state.selection.from]).toEqual(['<p>Hellom there</p>', 'Hellom there', 7])
  })

  test('keys pressed before the shared text arrives are never typed here when the focus has moved to another field as the rejoin\'s hello comes with the editor rebuilt', async () => {
    sessions.timing.helloMs = 60_000
    const { editor, ready, session: fake } = await selecting()
    const other = document.body.appendChild(document.createElement('input'))
    press('m')
    await ready()
    sessions.timing.afterBuild = () => {
      other.focus()
      fake.deps.ports.unlockInput(true)
    }

    fake.drop()

    await vi.waitFor(() => expect(fake.builds.length).toBe(2))
    await wait(20)
    expect([document.activeElement, editor().getHTML(), sessions.text(TEXT)]).toEqual([other, '<p>Hello there</p>', 'Hello there'])
  })

  test('keys pressed before the shared text arrives are never typed here at the owner\'s hello once the focus has moved to another field', async () => {
    sessions.timing.helloMs = 30
    const { editor } = await selecting()
    const other = document.body.appendChild(document.createElement('input'))

    press('x')
    other.focus()
    await vi.waitFor(() => expect([isShared(editor()), editor().isInitialized]).toEqual([true, true]))
    await wait(80)

    expect(document.activeElement).toBe(other)
    expect([editor().getHTML(), sessions.text(TEXT)]).toEqual(['<p>Hello there</p>', 'Hello there'])
  })

  test.each(['End', 'ArrowLeft'])('keys typed after %s, pressed with the focus still on the selected component, wait for the shared text and go in once, in order, where the text was clicked', async (key) => {
    const { editor, ready } = await selecting('<p>Hello there</p>', 5, 300)

    press(key)
    press('m')
    press('y')
    await ready()
    await wait(20)

    expect([editor().getHTML(), sessions.text(TEXT)]).toEqual(['<p>Hellomy there</p>', 'Hellomy there'])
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
    expect([editor().getHTML(), writes, sessions.text(TEXT)]).toEqual(['<p>Hello there</p>', [], 'Hello there'])
  })
})

describe('CwaTipTapEditor: while an earlier version is viewed', () => {
  async function viewing() {
    const on = await mountEditor('<p>Hello</p>')
    on.viewed.value = OLD
    on.readOnly.value = true
    await vi.waitFor(() => expect([on.editor().getHTML(), on.editor().isEditable]).toEqual([OLD, false]))
    return on
  }

  test('the old text is shown read-only, holds no shared text and never reaches it or the model', async () => {
    const on = await viewing()
    on.editor().commands.insertContentAt(1, 'x')
    await wait(20)

    expect([sessions.open(), on.writes, sessions.text(TEXT)]).toEqual([[], [], 'Hello'])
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
    const first = await mountEditor('<p>Hello</p>')
    const second = await mountEditor('<p>Hello</p>')
    first.editor().commands.insertContentAt(6, ' mine')
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Hello mine</p>'))
    second.editor().commands.insertContentAt(1, 'Theirs: ')
    await vi.waitFor(() => expect(first.editor().getHTML()).toBe('<p>Theirs: Hello mine</p>'))

    first.editor().commands.undo()

    expect(first.editor().getHTML()).toBe('<p>Theirs: Hello</p>')
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Theirs: Hello</p>'))
  })
})

describe('CwaTipTapEditor: a window writing under a 53-bit editor ID', () => {
  test('types, undoes and sends its caret under that ID, whole, and the other window reads its words and caret back at the same place', async () => {
    const wide = Number.MAX_SAFE_INTEGER
    sessions.clientIds.push(wide)
    const first = await mountEditor('<p>Hello</p>')
    const second = await mountEditor('<p>Hello</p>')
    first.editor().commands.insertContentAt(6, ' gone')
    first.editor().commands.undo()
    first.editor().commands.insertContentAt(6, ' wide')
    first.editor().commands.focus(9)
    const mine = first.session.current()!
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Hello wide</p>'))
    await vi.waitFor(() => expect(mine.provider.awareness.getLocalState()?.cursor).toBeDefined())
    const theirs = second.session.current()!
    applyAwarenessUpdate(theirs.provider.awareness, encodeAwarenessUpdate(mine.provider.awareness, [wide]), 'test')
    const anchor = Y.createRelativePositionFromJSON(theirs.provider.awareness.getStates().get(wide)!.cursor.anchor)

    expect([mine.doc.clientID, [...mine.doc.store.clients.keys()].includes(wide), anchor.item?.client, Y.createAbsolutePositionFromRelativePosition(anchor, theirs.doc)?.index]).toEqual([wide, true, wide, 8])
    await vi.waitFor(() => expect(document.querySelectorAll('.cwa-tiptap-caret-label').length).toBe(1))
  })
})

describe('CwaTipTapEditor: another window\'s caret', () => {
  async function withCaretOf(userId: string) {
    const mine = await mountEditor('<p>Hello there</p>')
    const join = mine.session.current()!
    const theirs = new Awareness(new Y.Doc())
    const at = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(join.doc.getXmlFragment(FRAGMENT), 0))
    theirs.setLocalState({ user: { userId, color: '#a8a29e' }, cursor: { anchor: at, head: at } })
    applyAwarenessUpdate(join.provider.awareness, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'test')
    return { mine, join, labels: () => [...document.querySelectorAll('.cwa-tiptap-caret-label')].map(label => label.textContent) }
  }

  test('this window sends only its person\'s id and colour, never a name', async () => {
    const { join } = await withCaretOf('/users/sam')

    const { name, ...rest } = join.provider.awareness.getLocalState()?.user ?? {}

    expect([name ?? undefined, rest]).toEqual([undefined, { userId: '/users/me', color: '#a8a29e' }])
  })

  test('is named as this window\'s presence knows the person, also when presence arrives after the caret', async () => {
    const { labels } = await withCaretOf('/users/sam')
    await vi.waitFor(() => expect(labels()).toEqual(['Someone']))

    presence.value = [{ clientId: 'sam', user: { id: '/users/sam' }, name: 'Sam', state: 'editing', expiresAt: Date.now() + 60_000, colour: '#c084fc', isSelf: false, idle: false }]

    await vi.waitFor(() => expect(labels()).toEqual(['Sam']))
  })

  test('other people\'s carets show again after a rebuild on a new join, and this window\'s caret is offered there as before', async () => {
    const { mine, join, labels } = await withCaretOf('/users/sam')
    await vi.waitFor(() => expect(labels()).toEqual(['Someone']))
    const offered = join.provider.awareness.getLocalState()?.user
    const before = mine.editor()

    mine.session.drop()
    await vi.waitFor(() => expect(mine.editor()).not.toBe(before))
    const rejoined = mine.session.current()!
    const theirs = new Awareness(new Y.Doc())
    const at = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(rejoined.doc.getXmlFragment(FRAGMENT), 0))
    theirs.setLocalState({ user: { userId: '/users/sam', color: '#a8a29e' }, cursor: { anchor: at, head: at } })
    applyAwarenessUpdate(rejoined.provider.awareness, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'test')

    await vi.waitFor(() => expect([labels(), rejoined.provider.awareness.getLocalState()?.user]).toEqual([['Someone'], offered]))
  })

  test('the same person\'s other window is named as yours', async () => {
    const { labels } = await withCaretOf('/users/me')

    await vi.waitFor(() => expect(labels()).toEqual(['You (other window)']))
  })
})

describe('CwaTipTapEditor: its saver and signing in and out', () => {
  test('the saver names the version the field shows while it is co-edited, and asks the session when the module flushes it', async () => {
    const { session, wrapper } = await mountEditor()
    vi.mocked(session.session.flush).mockResolvedValueOnce({ '@id': LIVE } as never)
    const named = [saver.iri!()]

    const flushed = await saver.flush!()
    await wrapper.setProps({ iri: '/component/html_contents/1-draft' })

    expect([named, flushed, saver.iri!()]).toEqual([[LIVE], { '@id': LIVE }, '/component/html_contents/1-draft'])
  })

  test('an editor saving through the model names no IRI to the saver', async () => {
    await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })

    expect(saver.iri!()).toBeUndefined()
  })

  test('sign-out, heard through useCwaEvents().on, leaves the shared text and the text read-only, naming no IRI to the saver', async () => {
    const { editor, session } = await mountEditor()

    events.tell('cwa:auth:signed-out', undefined)

    await vi.waitFor(() => expect([sessions.open(), isShared(editor()), editor().isEditable]).toEqual([[], false, false]))
    expect([saver.iri!(), session.joins.at(-1)!.endedBy]).toEqual([undefined, 'alone'])
  })

  test('sign-out closes the tab\'s one WebSocket, so the next join opens a new one with the cookie of whoever signs in next', async () => {
    await mountEditor()
    vi.mocked(closeTabSocket).mockClear()

    events.tell('cwa:auth:signed-out', undefined)

    expect(vi.mocked(closeTabSocket)).toHaveBeenCalledTimes(1)
  })

  test('a text the session refused goes read-only with the reason shown in it, and the saver keeps its place', async () => {
    const { editor, session, wrapper } = await mountEditor()

    session.refuse()

    await vi.waitFor(() => expect([editor().isEditable, saver.iri!(), wrapper.find('.cwa-tiptap-held[role=status]').text()]).toEqual([false, LIVE, REFUSED_MESSAGE]))
  })

  test('signing in again after the session refused the text asks it to connect again, and the text is editable once rejoined', async () => {
    const { editor, session } = await mountEditor()
    session.refuse()
    await vi.waitFor(() => expect(editor().isEditable).toBe(false))

    events.tell('cwa:auth:signed-in', { user: {} as never, method: 'password' })

    await vi.waitFor(() => expect([isShared(editor()), editor().isEditable, vi.mocked(session.session.connect).mock.calls.length]).toEqual([true, true, 2]))
  })

  test('sign-in, heard through useCwaEvents().on, rejoins the text, and an unmounted editor hears neither', async () => {
    const { editor, wrapper } = await mountEditor()
    events.tell('cwa:auth:signed-out', undefined)
    await vi.waitFor(() => expect(isShared(editor())).toBe(false))

    events.tell('cwa:auth:signed-in', { user: {} as never, method: 'password' })

    await vi.waitFor(() => expect([isShared(editor()), editor().isEditable]).toEqual([true, true]))
    wrapper.unmount()
    mounted.splice(mounted.indexOf(wrapper), 1)
    expect([events.listens('cwa:auth:signed-in'), events.listens('cwa:auth:signed-out')]).toEqual([false, false])
  })

  test('unmounting ends the session', async () => {
    const { wrapper, session } = await mountEditor()

    wrapper.unmount()
    mounted.splice(mounted.indexOf(wrapper), 1)

    expect([session.session.disconnect, sessions.open()]).toEqual([expect.any(Function), []])
    expect(session.session.disconnect).toHaveBeenCalledOnce()
  })
})
