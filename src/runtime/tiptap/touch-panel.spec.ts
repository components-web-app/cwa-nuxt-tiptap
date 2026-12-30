import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, ref } from 'vue'
import type { Editor } from '@tiptap/core'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaRealtime, useCwaScreen } from '#imports'
import { CwaServices } from '#cwa/cwa-services'
import { CwaEvents } from '#cwa/events/cwa-events'
import { CWA_EVENTS } from '#cwa/events/event-map'
import { managerPanelOf } from '#cwa/admin/editing/manager-panel'
import ManagerPanel from '#cwa/templates/components/main/admin/resource-manager/_parts/ManagerPanel.vue'
import { getResourceTypeFromIri } from '#cwa/resources/resource-utils'
import { axe } from '../../../test/utils/axe'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import TextPanel from './TextPanel.vue'
import { editorSessions as sessions } from '../../../test/utils/editor-session'
import { unmountAll } from '../../../test/utils/editor-field'

vi.mock('../co-editing/text-session', async original => ({ ...await original<typeof import('../co-editing/text-session')>(), useTextSession: (await import('../../../test/utils/editor-session')).editorSessions.useTextSession }))

const IRI = '/component/html_contents/1'
const state = vi.hoisted(() => ({ cwa: undefined as any, touch: undefined as any }))

mockNuxtImport('useCwa', () => () => state.cwa)
mockNuxtImport<typeof useCwaScreen>('useCwaScreen', () => () => ({ mobile: computed(() => false), tablet: computed(() => false), desktop: computed(() => true), widescreen: computed(() => false), touch: state.touch }))
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => false, on: () => () => {} }))

const mounted: VueWrapper[] = []

async function show(html = '<p>Hello there</p>', options: { touch?: boolean, shared?: boolean, props?: Record<string, unknown> } = {}) {
  const stored = ref<string | null>(html)
  sessions.seeds[`${IRI}#html`] = html
  state.touch = ref(options.touch ?? true)
  const selection = { iri: IRI, domElements: ref([]) }
  state.cwa = {
    services: new CwaServices(),
    events: new CwaEvents(CWA_EVENTS),
    admin: { resourceStackManager: { currentIri: ref(IRI), currentStackItem: ref(selection), forcePublishedVersion: ref(false) } },
    resources: {
      isNewResource: () => !options.shared,
      getResourceTypeFromIri,
      getResource: (iri: string) => computed(() => ({ data: { '@id': iri, 'html': stored.value } })),
      findPublishedComponentIri: () => ref(),
      findDraftComponentIri: () => ref(),
      isIriPublishableEquivalent: () => false,
    },
  }
  const model = { model: stored, remoteChange: ref(), focusedBy: ref([]), focusListeners: {}, state: ref({ status: 'idle' }), editorKey: { iri: () => IRI, field: 'html' }, readOnly: ref(false) }
  const wrapper = mount(CwaTipTapEditor, { props: { model: model as any, iri: IRI, field: 'html', ...options.props }, attachTo: document.body })
  const bar = mount(defineComponent(() => () => {
    const panel = managerPanelOf(state.cwa).value
    return panel ? h(ManagerPanel, { key: panel.key, panel, entry: () => document.querySelector<HTMLElement>('[data-testid="manager-panel-back"]') }) : undefined
  }), { attachTo: document.body })
  mounted.push(wrapper, bar)
  const editor = () => (wrapper.vm as unknown as { editor: Editor }).editor
  await vi.waitFor(() => expect([editor()?.isEditable, editor()?.isInitialized]).toEqual([!options.props?.disabled, true]))
  const button = (name: string) => bar.findAll('button').find(found => (found.attributes('aria-label') ?? found.text()) === name)
  return {
    wrapper, bar, editor, stored, button,
    press: async (name: string) => {
      await button(name)!.trigger('click')
      await settled()
    },
    names: () => bar.findAll('[data-testid="manager-tab"] button').map(found => found.attributes('aria-label') ?? found.text()),
    title: () => bar.find('[data-testid="manager-panel-title"]').exists() ? bar.get('[data-testid="manager-panel-title"]').text() : undefined,
    tap: async (at?: { from: number, to: number }) => {
      at && editor().commands.setTextSelection(at)
      editor().view.dom.focus()
      await settled()
    },
  }
}

async function settled() {
  await new Promise(resolve => setTimeout(resolve, 5))
  await flushPromises()
}

async function leave() {
  (document.activeElement as HTMLElement).blur()
  await settled()
}

beforeEach(() => {
  document.body.innerHTML = ''
})
afterEach(() => {
  unmountAll(mounted.reverse())
  sessions.reset()
})

const menus = (wrapper: VueWrapper) => [BubbleMenu, FloatingMenu].map(menu => wrapper.findComponent(menu as any).exists())

describe('the text panel: when it shows', () => {
  test('on a touch screen the focused text opens the panel and has no floating menus', async () => {
    const { wrapper, title, tap } = await show()
    expect(title()).toBeUndefined()

    await tap()

    expect([title(), menus(wrapper)]).toEqual(['Text', [false, false]])
  })

  test('the text tapped before its join opens no panel, whose buttons its lock would drop, and opens it once joined, with the focus kept', async () => {
    sessions.timing.joinMs = 100
    const { editor, title, tap } = await show(undefined, { shared: true })
    const alone = editor()
    await tap({ from: 1, to: 6 })
    const before = title()

    await vi.waitFor(() => expect(editor() !== alone && editor().isFocused).toBe(true))
    await settled()

    expect([before, title()]).toEqual([undefined, 'Text'])
  })

  test('with a mouse the menus stay and no panel opens', async () => {
    const { wrapper, title, tap } = await show(undefined, { touch: false })
    await tap()

    expect([title(), menus(wrapper)]).toEqual([undefined, [true, true]])
  })

  test('it stays open, never taken away for a moment, through a reconnect that builds the text again with the focus kept, and its buttons format the new editor', async () => {
    const { editor, title, tap, press } = await show(undefined, { shared: true })
    await tap({ from: 1, to: 6 })
    const before = editor()
    let gone = false
    const watching = new MutationObserver(() => document.querySelector('[data-cwa-tiptap-panel]') || (gone = true))
    watching.observe(document.body, { subtree: true, childList: true })

    sessions.last().drop()
    await vi.waitFor(() => expect(editor() !== before && editor().isFocused).toBe(true))
    await settled()
    watching.disconnect()
    const shown = title()
    editor().commands.setTextSelection({ from: 1, to: 6 })
    await press('Bold')

    expect([gone, shown, editor().getHTML(), sessions.text(`${IRI}#html`)]).toEqual([false, 'Text', '<p><strong>Hello</strong> there</p>', 'Hello there'])
  })

  test('leaving the text closes it', async () => {
    const { title, tap } = await show()
    await tap()
    await leave()

    expect(title()).toBeUndefined()
  })

  test('moving to a field elsewhere on the page closes it, and the field keeps the focus', async () => {
    const { title, tap } = await show()
    const other = document.body.appendChild(document.createElement('input'))
    await tap()
    other.focus()
    await settled()

    expect([title(), document.activeElement]).toEqual([undefined, other])
  })

  test('once closed with its own button, tapping the text opens it again', async () => {
    const { title, tap, press, editor } = await show()
    await tap()
    await press('Close Text')
    expect(title()).toBeUndefined()

    editor().view.dom.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settled()

    expect(title()).toBe('Text')
  })

  test('the Link field keeps it open, and leaving that field for the page closes it', async () => {
    const { title, tap, press } = await show()
    await tap({ from: 1, to: 6 })
    await press('Link')
    expect([title(), document.activeElement?.getAttribute('type')]).toEqual(['Link', 'url'])

    await leave()

    expect(title()).toBeUndefined()
  })

  test('it closes when the text becomes read-only with the Link field focused, so nothing is changed that is not saved', async () => {
    const { wrapper, title, tap, press } = await show()
    await tap({ from: 1, to: 6 })
    await press('Link')
    await wrapper.setProps({ disabled: true })
    await settled()

    expect(title()).toBeUndefined()
  })

  test('its own close button can be focused without closing it', async () => {
    const { title, tap, button } = await show()
    await tap()
    button('Close Text')!.element.focus()
    await settled()

    expect(title()).toBe('Text')
  })

  test('it closes when the text becomes read-only, and when a mouse takes over from touch', async () => {
    const { wrapper, title, tap } = await show()
    await tap()
    state.touch.value = false
    await settled()
    expect([title(), menus(wrapper)]).toEqual([undefined, [true, true]])

    state.touch.value = true
    await leave()
    await tap()
    expect([title(), menus(wrapper)]).toEqual(['Text', [false, false]])
    await wrapper.setProps({ disabled: true })
    await settled()
    expect(title()).toBeUndefined()
  })

  test('it closes when a conflict message makes the shared text read-only, also with the Link field focused, so none of its buttons is refused unseen', async () => {
    const { editor, title, tap, press } = await show(undefined, { shared: true })
    await vi.waitFor(() => expect(editor().extensionManager.extensions.some(extension => extension.name === 'collaboration')).toBe(true))
    await tap({ from: 1, to: 6 })
    await press('Link')
    const open = title()

    sessions.last().session.conflict.value = { text: 'Hello mine' }
    await settled()

    expect([open, editor().isEditable, title()]).toEqual(['Link', false, undefined])
  })

  test('read-only text never opens it, and selecting the component does once it can be typed in', async () => {
    const { wrapper, title, editor } = await show(undefined, { props: { disabled: true } })
    editor().view.dom.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settled()
    expect(title()).toBeUndefined()

    await wrapper.setProps({ disabled: false })

    await vi.waitFor(() => expect([editor().isFocused, title()]).toEqual([true, 'Text']))
  })
})

describe('the text panel: its buttons', () => {
  test.each([['Bold', 'strong'], ['Italic', 'em'], ['Underline', 'u']])('%s changes the selected text, and shows pressed', async (name, tag) => {
    const { stored, tap, press, button } = await show()
    await tap({ from: 1, to: 6 })
    expect(button(name)!.attributes('aria-pressed')).toBe('false')

    await press(name)

    expect(stored.value).toBe(`<p><${tag}>Hello</${tag}> there</p>`)
    await vi.waitFor(() => expect(button(name)!.attributes('aria-pressed')).toBe('true'))
  })

  test('the style button names the current style, and picking one applies it and returns to the buttons', async () => {
    const { stored, title, tap, press, names, button } = await show()
    await tap({ from: 1, to: 1 })
    await press('Text, text style')
    expect([title(), names(), button('Text')!.attributes('aria-pressed')]).toEqual(['Text style', ['Text', 'H1', 'H2', 'Bullet List'], 'true'])

    await press('H2')
    expect([title(), stored.value?.startsWith('<h2>Hello there</h2>'), !!button('H2, text style')]).toEqual(['Text', true, true])

    await press('H2, text style')
    await press('Text')
    expect([title(), stored.value?.startsWith('<p>Hello there</p>')]).toEqual(['Text', true])
  })

  test('config hides a button with false and shows an opt-in one with true, as in the menus', async () => {
    const { tap, press, names } = await show(undefined, { props: { config: { h1: false, bold: false, language: false, orderedList: true } } })
    await tap()
    expect(names()).toEqual(['Text, text style', 'Italic', 'Underline', 'Link'])

    await press('Text, text style')
    expect(names()).toEqual(['Text', 'H2', 'Bullet List', 'Numbered List'])
  })

  test.each([
    ['noMenu', { noMenu: true }],
    ['a config without any button', { config: Object.fromEntries(['h1', 'h2', 'bold', 'italic', 'underline', 'link', 'language', 'bulletList'].map(style => [style, false])) }],
  ])('%s means no panel', async (_, props) => {
    const { title, tap } = await show(undefined, { props })
    await tap()

    expect(title()).toBeUndefined()
  })

  test('every view has no accessibility faults', async () => {
    const { bar, tap, press } = await show()
    await tap({ from: 1, to: 6 })
    for (const name of ['Text, text style', 'Link', 'Language']) {
      expect(await axe(bar.element.parentElement!)).toHaveNoViolations()
      await press(name)
      expect(await axe(bar.element.parentElement!)).toHaveNoViolations()
      await press('Back to Text')
    }
  })
})

describe('the text panel: links and languages', () => {
  async function typeAddress(bar: VueWrapper, address: string) {
    await bar.get('input[type="url"]').setValue(address)
  }

  test('Apply links the selected text, returns to the buttons and leaves the text focused', async () => {
    const { bar, stored, title, tap, press, editor } = await show()
    await tap({ from: 1, to: 6 })
    await press('Link')
    await typeAddress(bar, '/visit')
    await press('Apply')

    expect(stored.value).toMatch(/^<p><a [^>]*href="\/visit"[^>]*>Hello<\/a> there<\/p>$/)
    expect(stored.value).not.toContain('target=')
    expect([title(), document.activeElement]).toEqual(['Text', editor().view.dom])
  })

  test('the keyboard\'s Enter applies it, in a new tab when that is on', async () => {
    const { bar, stored, tap, press } = await show()
    await tap({ from: 1, to: 6 })
    await press('Link')
    await typeAddress(bar, 'https://example.com')
    await bar.get('[role="switch"]').trigger('click')
    await bar.get('input[type="url"]').trigger('keydown', { key: 'Enter' })

    expect(stored.value).toMatch(/<a (?=[^>]*target="_blank")[^>]*href="https:\/\/example\.com"/)
  })

  test.each(['', 'visit us', '//example.com', 'javascript:alert(1)'])('an address like "%s" is refused, with the reason', async (address) => {
    const { bar, stored, title, tap, press } = await show()
    await tap({ from: 1, to: 6 })
    await press('Link')
    await typeAddress(bar, address)
    await press('Apply')

    expect([title(), stored.value]).toEqual(['Link', '<p>Hello there</p>'])
    expect(document.body.textContent).toContain('Start with /')
  })

  test('opens on the link under the cursor, which Remove link takes away', async () => {
    const { bar, stored, title, tap, press } = await show('<p><a target="_blank" href="/about">Hello</a> there</p>')
    await tap({ from: 3, to: 3 })
    await press('Link')
    expect([bar.get<HTMLInputElement>('input[type="url"]').element.value, bar.get('[role="switch"]').attributes('aria-checked')]).toEqual(['/about', 'true'])

    await press('Remove link')

    expect([title(), stored.value]).toEqual(['Text', '<p>Hello there</p>'])
  })

  test('the back arrow returns to the buttons and the text, even after the bar took the focus from the Link field', async () => {
    const { title, tap, press, editor } = await show()
    await tap({ from: 1, to: 6 })
    await press('Link')
    ;(document.activeElement as HTMLElement).blur()
    await press('Back to Text')

    expect([title(), document.activeElement, editor().state.selection.to]).toEqual(['Text', editor().view.dom, 6])
  })

  test('a language marks the selected text, right to left where it is written so, and can be removed', async () => {
    const { stored, title, tap, press, button } = await show()
    await tap({ from: 1, to: 6 })
    await press('Language')
    expect(button('Remove language')).toBeUndefined()
    await press('French')
    expect([title(), stored.value]).toEqual(['Text', '<p><span lang="fr">Hello</span> there</p>'])

    await press('Language')
    expect(button('French')!.attributes('aria-pressed')).toBe('true')
    await press('Arabic')
    expect(stored.value).toBe('<p><span lang="ar" dir="rtl">Hello</span> there</p>')

    await press('Language')
    await press('Remove language')
    expect(stored.value).toBe('<p>Hello there</p>')
  })

  test('with no text selected, Link and Language are unavailable and say why', async () => {
    const { bar, title, tap, press, button } = await show()
    await tap({ from: 3, to: 3 })
    await press('Link')
    await press('Language')

    expect([title(), button('Link')!.attributes('aria-disabled'), button('Language')!.attributes('aria-disabled')]).toEqual(['Text', 'true', 'true'])
    expect(bar.text()).toContain('Select some text first')
  })

  test('choosing the language the text already has keeps its direction', async () => {
    const html = '<p><span lang="ps" dir="rtl">Hello</span> there</p>'
    const { editor, tap, press, names } = await show(html)
    await tap({ from: 3, to: 3 })
    await press('Language')
    await press(names()[1]!)

    expect(editor().getHTML()).toBe(html)
  })

  test('a language the panel does not offer is shown first, as the current one', async () => {
    const { tap, press, names, button } = await show('<p><span lang="fr-CA">Hello</span> there</p>')
    await tap({ from: 3, to: 3 })
    await press('Language')

    expect([names()[1], button(names()[1]!)!.attributes('aria-pressed')]).toEqual(['Canadian French', 'true'])
  })
})

test('the text panel waits while there is no editor, and then works on the new one', async () => {
  const { editor, stored } = await show(undefined, { touch: false })
  const panel = mount(TextPanel, { props: { editor: undefined }, attachTo: document.body })
  mounted.push(panel)
  expect(panel.find('button').exists()).toBe(false)

  await panel.setProps({ editor: editor() as any })
  editor().commands.setTextSelection({ from: 1, to: 6 })
  await panel.get('[aria-label="Bold"]').trigger('click')

  expect(stored.value).toBe('<p><strong>Hello</strong> there</p>')
})
