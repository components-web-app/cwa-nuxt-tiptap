// @vitest-environment nuxt
import { afterEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, reactive, ref, toRef } from 'vue'
import * as Y from 'yjs'
import type { Editor } from '@tiptap/core'
import { Extension, getSchema } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { FocusedPeer } from '#cwa/composables/cwa-resource-model'
import type { RealtimeEventHandler, RealtimePeer } from '#cwa/composables/cwa-realtime'
import { BubbleMenu, FloatingMenu } from '@tiptap/vue-3/menus'
import { encodeUpdate } from '../co-editing/y-sync'
import { FIELD, seedUpdate } from './y-seed'
import { htmlHash } from '../co-editing/y-state'
import { NEW_RESOURCE_IRI } from '#cwa/storage/stores/resources/state'
import { CwaUiLinkPopover } from '#components'
import { useCwaHtmlField } from '../html-field/useCwaHtmlField'
import type { CwaTipTapConfig } from './config'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { axe } from '../../../test/utils/axe'
import { getResourceTypeFromIri } from '#cwa/resources/resource-utils'
import { CwaServices } from '#cwa/cwa-services'

const siteConfigs = vi.hoisted(() => [] as CwaTipTapConfig[])
vi.mock('#build/cwa-tiptap-config', () => ({ default: siteConfigs }))

const LIVE = '/component/html_contents/1'
const DRAFT = '/component/html_contents/1-draft'

interface Tab {
  clientId: string
  live: boolean
  unlisted?: boolean
  deaf?: boolean
  name: string
  colour: string
  handlers: Record<string, (message: any) => void>
}

const realtime = vi.hoisted(() => ({
  registry: undefined as undefined | { tabs: Tab[] },
  current: undefined as undefined | { tab: Tab, cwa: object },
  sent: [] as { from: string, event: string, data: any }[],
  delayMs: 5,
  generation: 0,
  model: undefined as unknown,
}))

mockNuxtImport('useCwa', () => () => realtime.current!.cwa)

mockNuxtImport('useCwaResourceModel', () => () => realtime.model)

mockNuxtImport('useCwaRealtime', () => (iri: () => string | undefined) => {
  const tab = realtime.current!.tab
  const registry = realtime.registry!
  return {
    iri,
    peers: computed<RealtimePeer[]>(() => registry.tabs.filter(other => other !== tab && other.live && !other.unlisted).map(other => ({
      clientId: other.clientId, user: { id: `/users/${other.name}`, name: other.name }, name: other.name, state: 'editing', expiresAt: Date.now() + 45_000, colour: other.colour, isSelf: false, idle: false,
    }))),
    send: (event: string, data: unknown) => {
      if (!tab.live) {
        return false
      }
      const published = JSON.parse(JSON.stringify(data))
      realtime.sent.push({ from: tab.clientId, event, data: published })
      const generation = realtime.generation
      setTimeout(() => generation === realtime.generation && registry.tabs.filter(other => other !== tab && other.live && !other.deaf).forEach(other => other.handlers[event]?.({ clientId: tab.clientId, user: { id: `/users/${tab.name}`, name: tab.name }, name: tab.name, colour: tab.colour, isSelf: false, event, data: published })), realtime.delayMs)
      return true
    },
    on: (event: string, handler: RealtimeEventHandler) => {
      tab.handlers[event] = handler
      return () => {
        delete tab.handlers[event]
      }
    },
  }
})

realtime.registry = reactive({ tabs: [] as Tab[] })

const schema = getSchema([StarterKit])
const alpha4Schema = getSchema([StarterKit.configure({ link: { HTMLAttributes: { target: null } } })])

function bundle() {
  const items = new Map<string, Record<string, any>>()
  let created = 0
  const latency = { ms: 0 }
  const fetch = vi.fn(async (url: string, options: Record<string, any> = {}) => {
    latency.ms && await new Promise(resolve => setTimeout(resolve, latency.ms))
    if (!options.method) {
      const key = `${options.query.component ?? options.query.pageData}|${options.query.field}`
      return { member: items.has(key) ? [structuredClone(items.get(key))] : [] }
    }
    if (options.method === 'POST') {
      const key = `${options.body.component ?? options.body.pageData}|${options.body.field}`
      if (items.has(key)) {
        throw Object.assign(new Error('422'), { response: { status: 422 } })
      }
      items.set(key, { '@id': `/_/collaboration_states/${++created}`, ...options.body, '_metadata': { version: 1 } })
      return structuredClone(items.get(key))
    }
    const item = [...items.values()].find(stored => stored['@id'] === url)!
    if (options.headers['if-match'] !== `"${item._metadata.version}"`) {
      throw Object.assign(new Error('412'), { response: { status: 412 }, data: structuredClone(item) })
    }
    Object.assign(item, options.body, { _metadata: { version: item._metadata.version + 1 } })
    return structuredClone(item)
  })
  return {
    fetch,
    latency,
    items,
    store(iri: string, html: string, edit?: (doc: Y.Doc) => void, readWith = schema) {
      const doc = new Y.Doc()
      Y.applyUpdate(doc, seedUpdate(html, readWith, undefined, { preserveWhitespace: true }))
      edit?.(doc)
      items.set(`${iri}|html`, { '@id': `/_/collaboration_states/${++created}`, 'component': iri, 'field': 'html', 'state': encodeUpdate(Y.encodeStateAsUpdate(doc)), 'htmlHash': htmlHash(html), '_metadata': { version: 1 } })
    },
    writes: () => fetch.mock.calls.filter(([, options]) => options?.method),
  }
}

let api = bundle()
const mounted: VueWrapper[] = []

function resourceModel(html: string | null) {
  const stored = ref<string | null>(html)
  const held = ref()
  const focused = ref<FocusedPeer[]>([])
  const saving = ref(false)
  const lastWrite = ref<string>()
  const version = ref<number>()
  const viewed = ref<string>()
  const shown = ref<string>()
  const readOnly = ref(false)
  const restored = ref<{ html: string | null | undefined, at: number }>()
  const writes: (string | null | undefined)[] = []
  return {
    stored,
    lastWrite,
    version,
    viewed,
    shown,
    readOnly,
    restored,
    held,
    focused,
    saving,
    writes,
    field: {
      model: computed<string | null | undefined>({ get: () => shown.value ?? viewed.value ?? stored.value, set: (value) => {
        writes.push(value)
        if (readOnly.value) {
          return
        }
        stored.value = value ?? null
      } }),
      remoteChange: computed(() => held.value),
      focusedBy: computed(() => focused.value),
      focusListeners: { onFocusin: vi.fn(), onFocusout: vi.fn(), onPointerdown: vi.fn() },
      state: computed(() => ({ status: saving.value ? 'saving' : 'idle', waiting: false, slow: false })),
      editorKey: { iri: () => LIVE, field: 'html' },
      readOnly: computed(() => readOnly.value),
      restored,
    },
  }
}

function tab(name: string, colour = '#c084fc') {
  const created: Tab = { clientId: `tab-${name}`, live: true, name, colour, handlers: {} }
  realtime.registry!.tabs.push(created)
  return realtime.registry!.tabs.at(-1)!
}

function cwaFor(model: ReturnType<typeof resourceModel>, drafts: Record<string, string> = {}) {
  return {
    services: new CwaServices(),
    cwaFetch: { fetch: api.fetch },
    resources: {
      isNewResource: (iri: string) => iri === NEW_RESOURCE_IRI,
      getResourceTypeFromIri,
      getResource: (iri: string) => computed(() => ({ data: { '@id': iri, 'html': model.viewed.value ?? model.stored.value, '_metadata': { version: model.version.value, lastWrite: model.lastWrite.value ? { clientId: model.lastWrite.value } : undefined } } })),
      findPublishedComponentIri: (iri: string) => computed(() => drafts[iri]),
      findDraftComponentIri: () => computed(() => undefined),
      isIriPublishableEquivalent: () => false,
    },
  }
}

async function mountEditor(html: string | null = '<p>Hello there</p>', options: { name?: string, iri?: string, disabled?: boolean, sameTabAs?: { tab: Tab, cwa: object }, drafts?: Record<string, string>, editable?: boolean, props?: Record<string, unknown> } = {}) {
  const model = resourceModel(html)
  const on = options.sameTabAs?.tab ?? tab(options.name ?? 'me')
  const cwa = options.sameTabAs?.cwa ?? cwaFor(model, options.drafts)
  realtime.current = { tab: on, cwa }
  const wrapper = mount(CwaTipTapEditor, { props: { model: model.field as any, iri: options.iri ?? LIVE, field: 'html', disabled: options.disabled, ...options.props }, attachTo: document.body })
  mounted.push(wrapper)
  await vi.waitFor(() => expect([editorOf(wrapper)?.isEditable, editorOf(wrapper)?.isInitialized]).toEqual([options.editable ?? !options.disabled, true]), { timeout: 4000 })
  return { ...model, wrapper, tab: on, cwa, editor: () => editorOf(wrapper)! }
}

async function pair(html: string, options: Parameters<typeof mountEditor>[1] = {}) {
  const first = await mountEditor(html, { ...options, name: 'first' })
  const second = await mountEditor(html, { ...options, name: 'second' })
  await vi.waitFor(() => expect([yjsSent('tab-first').length, yjsSent('tab-second').length].every(count => count > 0)).toBe(true))
  await wait(50)
  const id = (from: string) => yjsSent(from).at(-1)!.data.id as number
  return id('tab-first') < id('tab-second') ? [first, second] as const : [second, first] as const
}

function editorOf(on: VueWrapper): Editor | undefined {
  return (on.vm as unknown as { editor?: Editor }).editor
}

function docOf(editor: Editor) {
  return editor.extensionManager.extensions.find(extension => extension.name === 'collaboration')!.options.document as Y.Doc
}

function carets() {
  return [...document.querySelectorAll<HTMLElement>('[data-remote-cursor]')].map(caret => caret.textContent)
}

function yjsSent(from?: string) {
  return realtime.sent.filter(sent => sent.event === 'yjs:html' && (!from || sent.from === from))
}

function end(editor: Editor) {
  return editor.state.doc.content.size - 1
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

afterEach(() => {
  siteConfigs.length = 0
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  realtime.registry!.tabs.splice(0).forEach((gone) => {
    gone.live = false
  })
  realtime.sent = []
  realtime.delayMs = 5
  realtime.generation++
  api = bundle()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('CwaTipTapEditor: the co-editing reference editor (#429)', () => {
  test('the bar\'s Edit on page finds it only while it is editable, and opening it focuses it with the caret at the end (#461)', async () => {
    const { findInlineEditor, openInlineEditor } = await import('#cwa/admin/editing/inline-editors')
    const disabled = await mountEditor('<p>Hello</p>', { disabled: true })
    expect(findInlineEditor(disabled.cwa as never, { iri: () => LIVE, field: 'html' })).toBeUndefined()
    disabled.wrapper.unmount()

    const { editor, cwa } = await mountEditor('<p>Hello</p>')
    const found = findInlineEditor(cwa as never, { iri: () => LIVE, field: 'html' })!
    expect(found.element()).toBe(editor().view.dom)

    openInlineEditor(found)
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    expect(editor().state.selection.from).toBe(end(editor()))
  })

  test('the editable editor is a multi-line textbox named for its field, and the read-only one is not a textbox at all, so it is never an unnamed one (#461, #668)', async () => {
    const readOnly = await mountEditor('<p>Hello</p>', { disabled: true })
    expect(readOnly.editor().view.dom.getAttribute('role')).toBe('presentation')
    expect(readOnly.editor().view.dom.hasAttribute('aria-label')).toBe(false)
    expect(await axe(document.body)).toHaveNoViolations()
    readOnly.wrapper.unmount()

    const { editor } = await mountEditor('<p>Hello</p>')
    await vi.waitFor(() => expect(editor().view.dom.getAttribute('aria-label')).toBe('Content'))
    expect(editor().view.dom.getAttribute('role')).toBe('textbox')
    expect(editor().view.dom.getAttribute('aria-multiline')).toBe('true')
  })

  test('says it is ready once, only when its text is in the page, so the component can keep its read-only HTML on screen until then (#647)', async () => {
    const shownWhenReady: boolean[] = []
    const model = resourceModel('<p>Hello there</p>')
    realtime.current = { tab: tab('me'), cwa: cwaFor(model) }
    const wrapper = mount(CwaTipTapEditor, {
      props: { model: model.field as any, iri: LIVE, field: 'html', onReady: () => shownWhenReady.push(!!document.querySelector('.ProseMirror')?.textContent?.includes('Hello there')) },
      attachTo: document.body,
    })
    mounted.push(wrapper)

    await vi.waitFor(() => expect(shownWhenReady).toEqual([true]))
    await vi.waitFor(() => expect(editorOf(wrapper)?.isEditable).toBe(true), { timeout: 4000 })
    await wait(50)
    expect(shownWhenReady).toEqual([true])
  })

  test('keeps a heading\'s id through loading and editing, so a #pricing link on the page still reaches it after a save', async () => {
    const { editor } = await mountEditor('<h2 id="pricing">Pricing</h2><p>Hello</p>')
    expect(editor().getHTML()).toBe('<h2 id="pricing">Pricing</h2><p>Hello</p>')
  })

  test('saves what is typed through the resource model', async () => {
    const { editor, stored } = await mountEditor('<p>Hello</p>')

    editor().commands.insertContentAt(6, ' world')

    expect(stored.value).toBe('<p>Hello world</p>')
  })

  test('another admin\'s saved HTML is applied in place while nobody else edits with you, keeping the cursor', async () => {
    const { editor, stored } = await mountEditor('<p>Hello there</p>')
    editor().commands.setTextSelection({ from: 3, to: 5 })

    stored.value = '<p>Hello there, Sam</p>'
    await nextTick()

    expect(editor().getHTML()).toBe('<p>Hello there, Sam</p>')
    expect(editor().state.selection.from).toBe(3)
    expect(editor().state.selection.to).toBe(5)
  })

  test('spaces typed in a row survive loading the stored HTML and another admin\'s save, as the editor shows them with pre-wrap', async () => {
    const { editor, stored } = await mountEditor('<p>Hello  there</p>')
    expect(editor().getHTML()).toBe('<p>Hello  there</p>')

    stored.value = '<p>Hello  there,   Sam</p>'
    await nextTick()

    expect(editor().getHTML()).toBe('<p>Hello  there,   Sam</p>')
  })

  test('stored HTML with line breaks between its blocks loads without empty paragraphs between them', async () => {
    const { editor } = await mountEditor('<p>One</p>\n    <p>Two</p>')
    expect(editor().getHTML()).toBe('<p>One</p><p>Two</p>')
  })

  test('a held conflict shows Use theirs / Keep mine', async () => {
    const { held, wrapper } = await mountEditor()
    expect(wrapper.find('[data-testid="remote-change"]').exists()).toBe(false)

    const keep = vi.fn()
    held.value = { user: { id: '/users/sam', name: 'Sam', isSelf: false }, name: 'Sam', value: '<p>Theirs</p>', accept: vi.fn(), keep }
    await nextTick()

    expect(wrapper.get('[data-testid="remote-change"]').text()).toContain('Sam changed this')
    expect(keep).not.toHaveBeenCalled()
  })

  test('is outlined for the other admins in it, and reports its own focus', async () => {
    const { focused, field, wrapper } = await mountEditor()

    focused.value = [{ user: { id: '/users/sam', name: 'Sam' }, name: 'Sam', colour: '#c084fc', isSelf: false, clientIds: ['tab-sam'] }]
    await nextTick()
    expect(wrapper.get('[data-testid="field-presence-flag"]').text()).toBe('Sam')

    await wrapper.trigger('focusin')
    expect(field.focusListeners.onFocusin).toHaveBeenCalled()
  })

  test('pressing a menu button never takes focus from the editor, so the field stays focused for the others', async () => {
    const { wrapper } = await mountEditor()

    const menus = [BubbleMenu, FloatingMenu].map(menu => wrapper.getComponent(menu).element as HTMLElement)
    const buttons = menus.flatMap(menu => [...menu.querySelectorAll('button')])
    expect(buttons.map(button => button.textContent!.trim())).toEqual(expect.arrayContaining(['H1', 'Bold', 'Link', 'Bullet List']))
    for (const button of buttons) {
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      button.dispatchEvent(press)
      expect(press.defaultPrevented).toBe(true)
    }
  })
})

describe('CwaTipTapEditor: what a site can change', () => {
  const buttons = (wrapper: VueWrapper, menu: typeof BubbleMenu | typeof FloatingMenu) => wrapper.findComponent(menu as any).exists() ? wrapper.getComponent(menu as any).findAll('button').map(button => button.text()) : undefined

  test('by default, the menus show every button but the numbered list and blockquote', async () => {
    const { wrapper } = await mountEditor()

    expect(buttons(wrapper, BubbleMenu)).toEqual(['H1', 'H2', 'Bold', 'Italic', 'Underline', 'Link', 'Language'])
    expect(buttons(wrapper, FloatingMenu)).toEqual(['H1', 'H2', 'Bullet List'])
  })

  test('config hides a button with false and shows an opt-in one with true', async () => {
    const { wrapper } = await mountEditor(undefined, { props: { config: { h1: false, link: false, orderedList: true, blockquote: true } } })

    expect(buttons(wrapper, BubbleMenu)).toEqual(['H2', 'Blockquote', 'Bold', 'Italic', 'Underline', 'Language'])
    expect(buttons(wrapper, FloatingMenu)).toEqual(['H2', 'Bullet List', 'Numbered List', 'Blockquote'])
  })

  test('the empty-line menu goes when config leaves it no buttons', async () => {
    const { wrapper } = await mountEditor(undefined, { props: { config: { h1: false, h2: false, bulletList: false } } })

    expect([buttons(wrapper, BubbleMenu)?.length, buttons(wrapper, FloatingMenu)]).toEqual([5, undefined])
  })

  test('noMenu hides both menus', async () => {
    const { wrapper } = await mountEditor(undefined, { props: { noMenu: true } })

    expect([buttons(wrapper, BubbleMenu), buttons(wrapper, FloatingMenu)]).toEqual([undefined, undefined])
  })

  test('a site\'s extension keeps markup the editor would drop, alone and in the shared document', async () => {
    const KeepClass = Extension.create({ name: 'keepClass', addGlobalAttributes: () => [{ types: ['paragraph'], attributes: { class: { default: null } } }] })
    const html = '<p class="lead">Hello</p>'
    const without = await mountEditor(html, { disabled: true })
    siteConfigs.push({ extensions: [KeepClass] })
    const alone = await mountEditor(html, { disabled: true })
    const shared = await mountEditor(html)

    expect([without, alone, shared].map(({ editor }) => editor().getHTML())).toEqual(['<p>Hello</p>', html, html])
  })

  test('toStoredHtml rewrites what is saved, and an empty editor still saves nothing', async () => {
    siteConfigs.push({ toStoredHtml: html => html.replaceAll('<p>', '<p data-stored="">') })
    const { editor, stored } = await mountEditor('<p>Hello</p>')

    editor().commands.insertContentAt(6, ' world')
    expect(stored.value).toBe('<p data-stored="">Hello world</p>')

    editor().commands.clearContent(true)
    expect(stored.value).toBeNull()
  })
})

describe('CwaTipTapEditor: links (#461)', () => {
  test('Link opens the kit link popover, never a prompt, and Apply links the selection with the new tab choice saved', async () => {
    const prompt = vi.fn()
    vi.stubGlobal('prompt', prompt)
    const { wrapper, editor, stored } = await mountEditor('<p>Hello there</p>')
    editor().commands.setTextSelection({ from: 1, to: 6 })
    const link = wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Link')!

    await link.trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[data-testid="link-popover"]')).not.toBeNull())
    expect(prompt).not.toHaveBeenCalled()
    const url = document.querySelector<HTMLInputElement>('[data-testid="link-popover"] input[type="url"]')!
    url.value = '/kitchens'
    url.dispatchEvent(new Event('input'))
    url.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

    await vi.waitFor(() => expect(stored.value).toContain('href="/kitchens"'))
    expect(stored.value).not.toContain('target=')

    await link.trigger('click')
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('[data-testid="link-popover"] input[type="url"]')?.value).toBe('/kitchens'))
    const newTab = document.querySelector<HTMLButtonElement>('[data-testid="link-popover"] [role="switch"]')!
    expect(newTab.getAttribute('aria-checked')).toBe('false')
    newTab.click()
    await vi.waitFor(() => expect(newTab.getAttribute('aria-checked')).toBe('true'))
    document.querySelector<HTMLInputElement>('[data-testid="link-popover"] input[type="url"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(stored.value).toContain('target="_blank"'))
    expect(stored.value).toContain('>Hello</a>')
    vi.unstubAllGlobals()
  })

  test('the popover shows the link under the caret and Remove link unlinks it', async () => {
    const { wrapper, editor, stored } = await mountEditor('<p><a target="_blank" rel="noopener noreferrer nofollow" href="/about">Hello</a> there</p>')
    editor().commands.setTextSelection(3)

    await wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Link')!.trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[data-testid="link-popover"]')).not.toBeNull())
    const panel = document.querySelector<HTMLElement>('[data-testid="link-popover"]')!
    expect(panel.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe('/about')
    expect(panel.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true')
    ;[...panel.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Remove link')!.click()

    await vi.waitFor(() => expect(stored.value).toBe('<p>Hello there</p>'))
  })
})

describe('CwaTipTapEditor: stored HTML the author did not change', () => {
  test.each([
    '<a href="/about">Hello</a>',
    '<a rel="nofollow" href="/about">Hello</a>',
    '<a target="_blank" rel="noopener noreferrer" href="/about">Hello</a>',
  ])('typing beside a link leaves it as it was: %s', async (link) => {
    const { editor, stored } = await mountEditor(`<p>${link} there</p>`)

    editor().commands.insertContentAt(end(editor()), '!')

    expect(stored.value).toBe(`<p>${link} there!</p>`)
  })

  test('Apply sends a new tab link with the rel the API stores', async () => {
    const { wrapper, editor, stored } = await mountEditor('<p><a rel="sponsored" href="/a">Hello</a> there</p>')
    editor().commands.setTextSelection({ from: 1, to: 6 })

    await wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Link')!.trigger('click')
    wrapper.getComponent(CwaUiLinkPopover).vm.$emit('apply', { href: '/b', newTab: true })
    await nextTick()

    expect(stored.value).toBe('<p><a target="_blank" rel="sponsored noopener noreferrer" href="/b">Hello</a> there</p>')
  })

  test.each([
    ['a heading', '<h2>Hello</h2>', 6, '<h2>Hello!</h2>'],
    ['a list', '<ul><li><p>Hello</p></li></ul>', 8, '<ul><li><p>Hello!</p></li></ul>'],
  ])('text that ends in %s gets no empty paragraph after it', async (_, before, at, after) => {
    const { editor, stored } = await mountEditor(before)

    editor().commands.insertContentAt(at, '!')

    expect(stored.value).toBe(after)
  })

  test('a line at the end stays when Edit on page puts the cursor after it', async () => {
    const { findInlineEditor, openInlineEditor } = await import('#cwa/admin/editing/inline-editors')
    const { editor, stored, cwa } = await mountEditor('<p>Hello</p><hr>')

    openInlineEditor(findInlineEditor(cwa as never, { iri: () => LIVE, field: 'html' })!)
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    expect(stored.value).toBe('<p>Hello</p><hr>')
    editor().view.dispatch(editor().state.tr.insertText('there'))

    expect(stored.value).toBe('<p>Hello</p><hr><p>there</p>')
  })

  test('opening text whose stored editing state came from an earlier release, with a rel on every link, saves nothing', async () => {
    const html = '<p><a href="/about">Hello</a> there</p>'
    api.store(LIVE, html, undefined, alpha4Schema)
    const { editor, stored, writes } = await mountEditor(html)
    await wait(2000)
    expect([writes, editor().getHTML()]).toEqual([[], html])

    editor().commands.insertContentAt(end(editor()), '!')

    expect(stored.value).toBe('<p><a href="/about">Hello</a> there!</p>')
  })

  test('typing held only in the editing state of an earlier release is kept and saved', async () => {
    api.store(LIVE, '<p><a href="/about">Hello</a> there</p>', (doc) => {
      ((doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(11, '!')
    }, alpha4Schema)
    const { editor, stored } = await mountEditor('<p><a href="/about">Hello</a> there</p>')

    await vi.waitFor(() => expect(stored.value).toContain('</a> there!</p>'), { timeout: 3000 })
    expect(editor().getText()).toBe('Hello there!')
  })

  test('Enter twice at the end of a final list carries on in a paragraph after it', async () => {
    const { editor, stored } = await mountEditor('<ul><li><p>Hello</p></li></ul>')
    editor().commands.focus('end')

    editor().commands.keyboardShortcut('Enter')
    editor().commands.keyboardShortcut('Enter')
    editor().commands.insertContent('there')

    expect(stored.value).toBe('<ul><li><p>Hello</p></li></ul><p>there</p>')
  })
})

describe('CwaTipTapEditor: a passage\'s language (#728)', () => {
  test('Language in the bubble menu opens the kit language popover for the selection, and Apply saves the span through the model', async () => {
    const { wrapper, editor, stored } = await mountEditor('<p>Hello bonjour there</p>')
    editor().commands.setTextSelection({ from: 7, to: 14 })
    const language = wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Language')!
    expect(language.attributes('aria-haspopup')).toBe('dialog')

    await language.trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[data-testid="language-popover"]')).not.toBeNull())
    expect(language.attributes('aria-expanded')).toBe('true')
    const panel = document.querySelector<HTMLElement>('[data-testid="language-popover"]')!
    const search = panel.querySelector<HTMLInputElement>('[data-testid="combobox-input"]')!
    search.value = 'fr-CA'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect(panel.querySelector('[role="option"][data-value="fr-CA"]')).not.toBeNull())
    panel.querySelector<HTMLElement>('[role="option"][data-value="fr-CA"]')!.click()
    await vi.waitFor(() => expect(panel.querySelector('[data-testid="language-chosen"]')!.textContent).toContain('· fr-CA'))
    ;[...panel.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Apply')!.click()

    await vi.waitFor(() => expect(stored.value).toBe('<p>Hello <span lang="fr-CA">bonjour</span> there</p>'))
  })

  test('Language shows as active inside a marked passage, opens on its language, and Remove language unmarks it', async () => {
    const { wrapper, editor, stored } = await mountEditor('<p>Hello <span lang="ar" dir="rtl">مرحبا</span> there</p>')
    editor().commands.setTextSelection(9)
    const language = () => wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Language')!
    await vi.waitFor(() => expect(language().classes()).toContain('cwa-tiptap-active'))

    await language().trigger('click')
    await vi.waitFor(() => expect(document.querySelector('[data-testid="language-popover"]')).not.toBeNull())
    const panel = document.querySelector<HTMLElement>('[data-testid="language-popover"]')!
    expect(panel.querySelector('[data-testid="language-chosen"]')!.textContent).toContain('· ar')
    ;[...panel.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Remove language')!.click()

    await vi.waitFor(() => expect(stored.value).toBe('<p>Hello مرحبا there</p>'))
  })
})

describe('CwaTipTapEditor: edits that merge, over Yjs (#435)', () => {
  test('opening the editor saves nothing, even when the stored HTML is not written the way TipTap writes it', async () => {
    const { writes } = await mountEditor('<p>Hello</p>\n')
    await wait(50)

    expect(writes).toEqual([])
  })

  test('a component not added yet is edited on its own, with no collaboration state and nothing sent to others, because the API has no state for it (#461)', async () => {
    const { editor, stored } = await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })
    await wait(50)

    editor().commands.insertContentAt(6, ' world')

    expect(stored.value).toBe('<p>Hello world</p>')
    expect(api.fetch).not.toHaveBeenCalled()
    expect(yjsSent()).toEqual([])
  })

  test('a component not added yet joins the shared document once it is added', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello</p>', { iri: NEW_RESOURCE_IRI })

    await wrapper.setProps({ iri: LIVE })

    await vi.waitFor(() => expect(docOf(editor())).toBeDefined())
    expect(api.fetch.mock.calls.map(([, options]) => options?.query?.component ?? options?.body?.component)).toContain(LIVE)
    expect(yjsSent('tab-me').length).toBeGreaterThan(0)
  })

  test('selecting and deselecting the component swaps the editors without errors or saves', async () => {
    const errors = vi.spyOn(console, 'error')
    const { wrapper, writes, editor } = await mountEditor('<p>Hello</p>', { disabled: true })

    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))
    await wrapper.setProps({ disabled: true })
    await vi.waitFor(() => expect(editor().isEditable).toBe(false))
    await wait(20)

    expect(errors.mock.calls.filter(([message]) => String(message).includes('tiptap'))).toEqual([])
    expect(writes).toEqual([])
  })

  test('deselecting before the shared document is ready keeps the read-only editor, which is never bound to it', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello</p>', { disabled: true })
    api.latency.ms = 50

    await wrapper.setProps({ disabled: false })
    await wrapper.setProps({ disabled: true })
    await wait(150)

    expect(editor().extensionManager.extensions.map((extension: { name: string }) => extension.name)).not.toContain('collaboration')
    expect(api.writes()).toEqual([])
  })

  test('two admins typing at once both end with every keystroke, once, and the saver saves the merge', async () => {
    const [saver, other] = await pair('<p>Hello world</p>')

    saver.editor().commands.insertContentAt(1, 'Sam: ')
    other.editor().commands.insertContentAt(end(other.editor()), '!')
    saver.editor().commands.insertContentAt(end(saver.editor()), ' and Alex')
    other.editor().commands.insertContentAt(1, 'Alex: ')

    await vi.waitFor(() => {
      expect(saver.editor().getHTML()).toBe(other.editor().getHTML())
      expect(saver.editor().getText()).toMatch(/^(Alex: Sam: |Sam: Alex: )Hello world( and Alex!|! and Alex)$/)
      expect(saver.stored.value).toBe(saver.editor().getHTML())
    }, { timeout: 5000 })
  })

  test('every window saves its own typing at once, so Publish in the window that typed waits for it', async () => {
    const [, other] = await pair('<p>Hello</p>')

    other.editor().commands.insertContentAt(6, ' world')

    expect(other.writes).toEqual(['<p>Hello world</p>'])
  })

  test('a window that only received others\' typing does not save it unless it saves for everyone', async () => {
    const [saver, other] = await pair('<p>Hello</p>')

    saver.editor().commands.insertContentAt(1, 'Oh, ')
    await vi.waitFor(() => expect(other.editor().getHTML()).toBe('<p>Oh, Hello</p>'))
    await wait(1800)

    expect(other.writes).toEqual([])
  })

  test('the saver saves what another window typed long after they both started', async () => {
    const [saver, other] = await pair('<p>Hello</p>')
    await wait(1800)

    other.editor().commands.insertContentAt(6, ' world')

    await vi.waitFor(() => expect(saver.stored.value).toBe('<p>Hello world</p>'), { timeout: 4000 })
  }, 10_000)

  test('the next lowest window takes over saving what others typed when the saver leaves', async () => {
    const [saver, other] = await pair('<p>Hello</p>')
    await wait(1800)
    saver.editor().commands.insertContentAt(1, 'Oh, ')
    await vi.waitFor(() => expect(other.editor().getHTML()).toBe('<p>Oh, Hello</p>'))
    await wait(1800)
    expect(other.writes).toEqual([])

    saver.tab.live = false

    await vi.waitFor(() => expect(other.stored.value).toBe('<p>Oh, Hello</p>'), { timeout: 4000 })
  }, 15_000)

  test('a window that has gone without a goodbye is forgotten once its presence goes, so updates stop being resent to it', async () => {
    const [gone, staying] = await pair('<p>Hello</p>')
    gone.tab.deaf = true
    staying.editor().commands.insertContentAt(6, ' world')
    await wait(2200)
    const resending = yjsSent(staying.tab.clientId).length
    await wait(1100)
    expect(yjsSent(staying.tab.clientId).length).toBeGreaterThan(resending)

    gone.tab.live = false
    await wait(100)
    const settled = yjsSent(staying.tab.clientId).length
    await wait(1500)

    expect(yjsSent(staying.tab.clientId).length).toBe(settled)
  }, 10_000)

  test('a co-editor\'s save arriving through the model is not applied over the shared document', async () => {
    const [saver, other] = await pair('<p>Hello</p>')
    other.editor().commands.insertContentAt(6, ' world')
    await vi.waitFor(() => expect(saver.editor().getHTML()).toBe('<p>Hello world</p>'))

    saver.lastWrite.value = other.tab.clientId
    saver.stored.value = '<p>An older save</p>'
    other.lastWrite.value = saver.tab.clientId
    other.stored.value = '<p>Another older save</p>'
    await wait(50)

    expect(saver.editor().getHTML()).toBe('<p>Hello world</p>')
    expect(other.editor().getHTML()).toBe('<p>Hello world</p>')
  })

  test('a save held as a conflict is kept for you while you edit with others, sending what the editor shows now', async () => {
    const [saver, other] = await pair('<p>Hello</p>')
    saver.editor().commands.insertContentAt(1, 'Oh, ')
    await vi.waitFor(() => expect(other.editor().getHTML()).toBe('<p>Oh, Hello</p>'))
    const sentWhenKept: (string | null | undefined)[] = []
    const keep = vi.fn(async () => {
      sentWhenKept.push(other.field.model.value)
    })
    const accept = vi.fn()

    other.held.value = { user: { id: '/users/sam', name: 'Sam', isSelf: false }, name: 'Sam', value: '<p>Theirs</p>', accept, keep }
    await nextTick()

    expect(keep).toHaveBeenCalled()
    expect(accept).not.toHaveBeenCalled()
    expect(sentWhenKept).toEqual(['<p>Oh, Hello</p>'])
  })

  test.each([
    ['is kept for you once they are listed', 'the listed admin', false, 1],
    ['waits for your choice while they are not listed', 'the listed admin', true, 0],
    ['waits for your choice when somebody else saved it', 'someone else', false, 0],
    ['waits for your choice when nobody is named for it', undefined, false, 0],
  ])('a conflict that arrives before the other admin is listed on the page %s', async (_, writer, unlisted, kept) => {
    const [saver, other] = await pair('<p>Hello</p>')
    saver.tab.unlisted = true
    await nextTick()
    saver.editor().commands.insertContentAt(1, 'Oh, ')
    await vi.waitFor(() => expect(other.editor().getHTML()).toBe('<p>Oh, Hello</p>'))
    const sentWhenKept: (string | null | undefined)[] = []
    const accept = vi.fn()

    other.version.value = 7
    other.lastWrite.value = writer === 'the listed admin' ? saver.tab.clientId : writer
    other.held.value = { user: { id: '/users/sam', name: 'Sam', isSelf: false }, name: 'Sam', value: '<p>Theirs</p>', accept, keep: () => {
      sentWhenKept.push(other.field.model.value)
      other.held.value = undefined
    } }
    await wait(50)
    expect(sentWhenKept).toEqual([])
    saver.tab.unlisted = unlisted
    await wait(1300)

    expect(sentWhenKept).toEqual(Array(kept).fill('<p>Oh, Hello</p>'))
    expect(accept).not.toHaveBeenCalled()
    expect(other.editor().getHTML()).toBe('<p>Oh, Hello</p>')
  })

  test('a conflict with what the editor already shows is taken, sending nothing', async () => {
    const [, other] = await pair('<p>Hello</p>')
    const keep = vi.fn()
    const accept = vi.fn()

    other.held.value = { user: { id: '/users/sam', name: 'Sam', isSelf: false }, name: 'Sam', value: '<p>Hello</p>\n', accept, keep }
    await nextTick()

    expect(accept).toHaveBeenCalled()
    expect(keep).not.toHaveBeenCalled()
    expect(other.writes).toEqual([])
  })

  test('typing only another window has saved survives both windows moving to the draft that save made', async () => {
    const [saver, other] = await pair('<p>Hello</p>', { drafts: { [DRAFT]: LIVE } })
    await wait(1800)
    other.editor().commands.insertContentAt(1, 'Oh, ')
    await vi.waitFor(() => expect(saver.editor().getHTML()).toBe('<p>Oh, Hello</p>'))

    await Promise.all([saver, other].map(window => window.wrapper.setProps({ disabled: true })))
    await wait(100)
    await Promise.all([saver, other].map(window => window.wrapper.setProps({ iri: DRAFT, disabled: false })))
    await vi.waitFor(() => expect([saver.editor().isEditable, other.editor().isEditable]).toEqual([true, true]), { timeout: 4000 })
    await wait(2000)

    expect([saver.editor().getHTML(), other.editor().getHTML()]).toEqual(['<p>Oh, Hello</p>', '<p>Oh, Hello</p>'])
  }, 15_000)

  test('moving from a draft published elsewhere to its live component, whose stored copy is older, neither applies nor saves that copy', async () => {
    const [saver] = await pair('<p>Hello draft</p>', { iri: DRAFT, drafts: { [DRAFT]: LIVE } })
    await wait(1800)

    saver.version.value = 3
    saver.stored.value = '<p>Hello</p>'
    await saver.wrapper.setProps({ iri: LIVE })
    await wait(1800)

    expect([saver.editor().getHTML(), saver.writes]).toEqual(['<p>Hello draft</p>', []])
  }, 10_000)

  test('an older save of this window\'s own arriving late is never applied over what it shows', async () => {
    const [saver] = await pair('<p>Hello</p>')
    saver.editor().commands.insertContentAt(6, ' A')
    saver.editor().commands.insertContentAt(8, 'B')
    expect(saver.writes).toEqual(['<p>Hello A</p>', '<p>Hello AB</p>'])

    saver.stored.value = '<p>Hello A</p>'
    await wait(50)

    expect(saver.editor().getHTML()).toBe('<p>Hello AB</p>')
  })

  test('the saver\'s save landing in a second editor of the same tab is its own, never applied over what another window typed meanwhile', async () => {
    const [saver, other] = await pair('<p>Hello</p>')
    const second = await mountEditor('<p>Hello</p>', { sameTabAs: saver })
    saver.editor().commands.insertContentAt(6, ' A')
    await vi.waitFor(() => expect(other.editor().getHTML()).toBe('<p>Hello A</p>'))
    other.editor().commands.insertContentAt(8, 'B')
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Hello AB</p>'))

    saver.lastWrite.value = saver.tab.clientId
    second.stored.value = '<p>Hello A</p>'
    await wait(50)

    expect([saver.editor().getHTML(), second.editor().getHTML(), other.editor().getHTML()]).toEqual(['<p>Hello AB</p>', '<p>Hello AB</p>', '<p>Hello AB</p>'])
  })

  test('a second editor for the same resource in one tab, such as a preview, shares the document and never sends a goodbye for it', async () => {
    const first = await mountEditor('<p>Hello</p>')
    const preview = await mountEditor('<p>Hello</p>', { sameTabAs: first })

    first.editor().commands.insertContentAt(6, ' world')
    expect(preview.editor().getHTML()).toBe('<p>Hello world</p>')

    mounted.pop()!.unmount()
    await wait(20)
    expect(yjsSent().some(sent => sent.data.bye)).toBe(false)
  })

  test('sends the Yjs updates as an event named after the field', async () => {
    const { editor } = await mountEditor('<p>Hello</p>')

    editor().commands.insertContentAt(6, '!')

    await vi.waitFor(() => expect(yjsSent('tab-me').length).toBeGreaterThan(0))
    expect(realtime.sent.map(sent => sent.event)).toEqual(realtime.sent.map(() => 'yjs:html'))
  })

  test('undo takes back only this admin\'s typing, never another admin\'s', async () => {
    const first = await mountEditor('<p>Hello</p>', { name: 'first' })
    const second = await mountEditor('<p>Hello</p>', { name: 'second' })
    first.editor().commands.insertContentAt(6, ' mine')
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Hello mine</p>'))
    second.editor().commands.insertContentAt(1, 'Theirs: ')
    await vi.waitFor(() => expect(first.editor().getHTML()).toBe('<p>Theirs: Hello mine</p>'))

    first.editor().commands.undo()

    expect(first.editor().getHTML()).toBe('<p>Theirs: Hello</p>')
    await vi.waitFor(() => expect(second.editor().getHTML()).toBe('<p>Theirs: Hello</p>'))
  })
})

describe('CwaTipTapEditor: the stored Yjs state (api-components-bundle#563)', () => {
  test('starts from a stored state made from the HTML it loaded, including typing that was not saved yet', async () => {
    api.store(LIVE, '<p>Hello</p>', (doc) => {
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText('Unsaved')])
      doc.getXmlFragment(FIELD).push([paragraph])
    })

    const { editor, stored } = await mountEditor('<p>Hello</p>')

    expect(api.fetch).toHaveBeenCalledWith('/_/collaboration_states', { query: { component: LIVE, field: 'html' } })
    expect(editor().getHTML()).toBe('<p>Hello</p><p>Unsaved</p>')
    await vi.waitFor(() => expect(stored.value).toBe('<p>Hello</p><p>Unsaved</p>'))
    await wait(20)
    expect(api.writes()).toEqual([])
  })

  test('editing page data, asks for and stores the state as page data, which the API keeps apart from components', async () => {
    await mountEditor('<p>Hello</p>', { iri: '/page_data/blog_articles/1' })

    await vi.waitFor(() => expect(api.writes()).toHaveLength(1))
    expect(api.fetch.mock.calls[0]![1]!.query).toEqual({ pageData: '/page_data/blog_articles/1', field: 'html' })
    expect(api.writes()[0]![1]!.body).toMatchObject({ pageData: '/page_data/blog_articles/1' })
  })

  test('editing a draft, asks for and stores the state under its published component, where the API keeps it', async () => {
    const { editor, saving, stored } = await mountEditor('<p>Hello</p>', { iri: DRAFT, drafts: { [DRAFT]: LIVE } })

    expect(api.fetch).toHaveBeenCalledWith('/_/collaboration_states', { query: { component: LIVE, field: 'html' } })
    editor().commands.insertContentAt(6, ' world')
    saving.value = true
    await nextTick()
    stored.value = '<p>Hello world</p>'
    saving.value = false
    await vi.waitFor(() => expect(api.items.has(`${LIVE}|html`)).toBe(true))
  })

  test('a stored state older than the HTML stays the start, and is brought up to the HTML as an edit, writing no HTML and storing the state again', async () => {
    api.store(LIVE, '<p>Older</p>')
    const older = api.items.get(`${LIVE}|html`)!.state

    const { editor, writes } = await mountEditor('<p>Hello</p>')

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Hello</p>'), { timeout: 4000 })
    const olderClients = [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(Uint8Array.from(atob(older), char => char.charCodeAt(0)))).keys()]
    expect([...Y.decodeStateVector(Y.encodeStateVector(docOf(editor()))).keys()]).toEqual(expect.arrayContaining(olderClients))
    await vi.waitFor(() => expect(api.items.get(`${LIVE}|html`)).toMatchObject({ htmlHash: htmlHash('<p>Hello</p>'), _metadata: { version: 2 } }), { timeout: 4000 })
    expect(writes).toEqual([])
  })

  test('selecting a field with no stored state creates it from the seed at once, and the next window starts from it', async () => {
    const first = await mountEditor('<p>Hello</p>', { name: 'first' })
    const alone = Y.encodeStateAsUpdate(docOf(first.editor()))
    first.wrapper.unmount()
    const second = await mountEditor('<p>Hello</p>', { name: 'second' })
    await wait(20)

    expect(api.writes().map(([, options]) => options?.method)).toEqual(['POST'])
    expect(Y.encodeStateAsUpdate(docOf(second.editor()))).toEqual(alone)
  })

  test('once the saver\'s HTML save is done, it stores the state with the hash of the HTML now stored', async () => {
    const { editor, saving, stored } = await mountEditor('<p>Hello</p>')

    editor().commands.insertContentAt(6, ' world')
    saving.value = true
    await nextTick()
    stored.value = '<p>Hello world</p>'
    saving.value = false

    await vi.waitFor(() => expect(api.items.get(`${LIVE}|html`)).toMatchObject({ htmlHash: htmlHash('<p>Hello world</p>'), _metadata: { version: 2 } }), { timeout: 4000 })
  })

  test('a window that does not save never writes the state', async () => {
    const [, other] = await pair('<p>Hello</p>')
    const writesBefore = api.writes().length

    other.editor().commands.insertContentAt(6, ' world')
    other.saving.value = true
    await nextTick()
    other.saving.value = false
    await wait(50)

    expect(api.writes().slice(writesBefore).filter(([, options]) => options?.method === 'PATCH' && options.body.htmlHash === htmlHash(other.stored.value))).toEqual([])
  })
})

describe('CwaTipTapEditor: the caret when the editor is rebuilt (#435)', () => {
  test('selecting the component keeps the caret where it was clicked, and focuses the editor', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    const text = editor().view.dom.querySelector('p')!.firstChild!
    document.getSelection()!.collapse(text, 5)

    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))

    await vi.waitFor(() => expect(editor().state.selection.from).toBe(6))
    expect(editor().isFocused).toBe(true)
  })

  test.each([[true, false], [false, true]])('swapping the editors never puts both in the page at once, where the browser\'s scroll anchoring could move a tall field to the top of the page (disabled %s → %s)', async (from, to) => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: from })
    const counts: number[] = []
    const observer = new MutationObserver(() => counts.push(document.querySelectorAll('.ProseMirror').length))
    observer.observe(document.body, { childList: true, subtree: true })

    await wrapper.setProps({ disabled: to })
    await vi.waitFor(() => expect(editor().isEditable).toBe(!to))
    await wait(20)
    observer.disconnect()

    expect(counts.length).toBeGreaterThan(0)
    expect(Math.max(...counts)).toBe(1)
  })

  test('after selecting rebuilds the editor for the shared session, the live editor still has the bubble and floating menus', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    const readOnly = editor()

    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))
    await nextTick()

    expect(editor()).not.toBe(readOnly)
    const keys = editor().state.plugins.map(plugin => (plugin as unknown as { key: string }).key)
    expect(keys.filter(key => /^(bubbleMenu|floatingMenu)\$/.test(key)).map(key => key.replace(/\$.*/, '')).sort()).toEqual(['bubbleMenu', 'floatingMenu'])
  })

  test('a click that focused the component around the editor, a tab stop in edit mode, still lets selecting focus the editor (#461)', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    const component = wrapper.element as HTMLElement
    component.setAttribute('tabindex', '0')
    document.getSelection()!.collapse(editor().view.dom.querySelector('p')!.firstChild!, 5)

    await wrapper.setProps({ disabled: false })
    component.focus()
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))

    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    component.removeAttribute('tabindex')
  })

  test('focus moved elsewhere while the editable editor is being created, as F6 to the manager bar right after selecting, is not taken back (#461)', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    const component = wrapper.element as HTMLElement
    component.setAttribute('tabindex', '0')
    const tab = document.body.appendChild(document.createElement('button'))
    const observer = new MutationObserver(() => {
      document.querySelector('.ProseMirror[contenteditable="true"]') && document.activeElement === component && tab.focus()
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })

    component.focus()
    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect([editor().isEditable, document.activeElement]).toEqual([true, tab]))
    await wait(50)
    observer.disconnect()

    expect(document.activeElement).toBe(tab)
    expect(editor().isFocused).toBe(false)
  })

  test('selecting focuses the editor as it is created, never a frame later, when focus could already have moved on (F6 to the manager bar) (#461)', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)

    await wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))

    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
  })

  test('a menu opened after selecting keeps focus when the editor becomes editable, so it stays open', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    document.getSelection()!.collapse(editor().view.dom.querySelector('p')!.firstChild!, 5)
    const menu = document.body.appendChild(document.createElement('button'))

    await wrapper.setProps({ disabled: false })
    menu.focus()
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))
    await wait(20)

    expect(document.activeElement).toBe(menu)
    expect(editor().isFocused).toBe(false)
  })
})

describe('CwaTipTapEditor: one click into the text (#648)', () => {
  async function clickedInto(points: { start: { x: number, y: number }, end?: { x: number, y: number } }, offsets: Record<number, number>) {
    const { replayEditClick } = await import('#cwa/admin/editing/edit-on-click')
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })
    window.getSelection()!.removeAllRanges()
    const text = () => editor().view.dom.querySelector('p')!
    const replay = replayEditClick({ replayClick: dispatch => dispatch() }, points, {
      elementFromPoint: () => text(),
      rectOf: () => ({ left: 0, top: 0, width: 10, height: 10 }),
      caretFromPoint: x => ({ node: text().firstChild!, offset: offsets[x]! }),
      frame: () => wait(16).then(() => {}),
    })
    await wrapper.setProps({ disabled: false })
    await replay
    return { wrapper, editor }
  }

  test('the read-only text opts in to edit on click, so a click on it selects and then edits where it was clicked', async () => {
    const { wrapper, editor } = await mountEditor('<p>Hello there</p>', { disabled: true })

    const opted = wrapper.find('[data-cwa-edit-on-click]')
    expect(opted.exists()).toBe(true)
    expect(opted.element.contains(editor().view.dom)).toBe(true)
  })

  test('selecting with one click puts the caret at the clicked point in the editor built for the shared document', async () => {
    const { editor } = await clickedInto({ start: { x: 40, y: 8 } }, { 40: 5 })

    await vi.waitFor(() => expect(editor().isEditable).toBe(true))
    expect(editor().isFocused).toBe(true)
    expect([editor().state.selection.anchor, editor().state.selection.head]).toEqual([6, 6])
  })

  test('selecting with a drag selects the dragged range in the editor, from where it started to where it ended', async () => {
    const { editor } = await clickedInto({ start: { x: 70, y: 8 }, end: { x: 20, y: 8 } }, { 70: 7, 20: 2 })

    expect([editor().state.selection.from, editor().state.selection.to]).toEqual([3, 8])
  })
})

describe('CwaTipTapEditor: keys pressed before the editor is ready', () => {
  async function selecting(html = '<p>Hello there</p>', offset = 5, latency = 40) {
    const mounted = await mountEditor(html, { disabled: true })
    const box = mounted.wrapper.element as HTMLElement
    box.setAttribute('tabindex', '0')
    box.focus()
    document.getSelection()!.collapse(mounted.editor().view.dom.querySelector('p:last-of-type')!.firstChild!, offset)
    api.latency.ms = latency
    await mounted.wrapper.setProps({ disabled: false })
    const editable = () => vi.waitFor(() => expect([mounted.editor().isEditable, mounted.editor().isFocused]).toEqual([true, true]))
    return { ...mounted, box, editable }
  }

  function press(key: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    document.activeElement!.dispatchEvent(event)
    return event
  }

  test('letters are typed once, in order, where the text was clicked, and saved, and an early space never scrolls the page', async () => {
    const { editor, editable, writes } = await selecting()

    const pressed = [' ', 'm', 'y'].map(key => press(key))
    await editable()

    expect(pressed.every(event => event.defaultPrevented)).toBe(true)
    await vi.waitFor(() => expect(writes.at(-1)).toBe('<p>Hello my there</p>'))
    expect(editor().state.selection.from).toBe(9)
  })

  test('once the editor is ready, keys are its own again', async () => {
    const { editor, editable } = await selecting()
    press('!')
    await editable()

    expect(press('?').defaultPrevented).toBe(false)
    expect(editor().getHTML()).toBe('<p>Hello! there</p>')
  })

  test.each([
    ['Enter splits the paragraph', '<p>Hello there</p>', 5, ['Enter', 'x'], '<p>Hello</p><p>x there</p>'],
    ['Backspace deletes the character before the caret', '<p>Hello there</p>', 5, ['Backspace', 'x'], '<p>Hellx there</p>'],
    ['Backspace deletes a whole emoji', '<p>Hi 👩‍👧 there</p>', 8, ['Backspace'], '<p>Hi  there</p>'],
    ['Backspace at the start of a paragraph joins it to the one before', '<p>One</p><p>Two</p>', 0, ['Backspace'], '<p>OneTwo</p>'],
    ['a # typed with Option, as on a UK Mac keyboard, works as any other', '<p>Title</p>', 0, [['#', { altKey: true }], ' '], '<h1>Title</h1>'],
    ['a character typed with AltGr works as any other', '<p>Hello there</p>', 5, [['@', { ctrlKey: true, altKey: true }]], '<p>Hello@ there</p>'],
    ['after a key that moves the caret, nothing more is typed where the caret no longer should be', '<p>Hello there</p>', 5, ['a', 'Shift', 'B', 'ArrowRight', 'c'], '<p>HelloaB there</p>'],
    ['after a shortcut, nothing more is typed', '<p>Hello there</p>', 5, ['a', ['b', { metaKey: true }], 'c'], '<p>Helloa there</p>'],
    ['Markdown shortcuts work', '<p>Title</p>', 0, ['#', ' '], '<h1>Title</h1>'],
  ] as [string, string, number, (string | [string, KeyboardEventInit])[], string][])('%s', async (_, html, offset, keys, expected) => {
    const { editor, editable } = await selecting(html, offset)

    keys.forEach(key => typeof key === 'string' ? press(key) : press(...key))
    await editable()

    expect(editor().getHTML()).toBe(expected)
  })

  test('a component selected from the keyboard takes them too, at the start of its text', async () => {
    const { editor, editable } = await selecting()
    document.getSelection()!.removeAllRanges()

    press('x')
    await editable()

    expect(editor().getHTML()).toBe('<p>xHello there</p>')
  })

  test('a key held down is typed once, so the Enter that selected the component never adds lines', async () => {
    const { editor, editable } = await selecting()

    press('x')
    press('x', { repeat: true })
    await editable()

    expect(editor().getHTML()).toBe('<p>Hellox there</p>')
  })

  test.each<[string, KeyboardEventInit]>([['s', { metaKey: true }], ['s', { ctrlKey: true }], ['f', { altKey: true }], ['Enter', { altKey: true }], ['Escape', {}], ['Tab', {}]])('shortcuts and keys that type nothing are left alone: %s %o', async (key, options) => {
    const { editor, editable } = await selecting()

    expect(press(key, options).defaultPrevented).toBe(false)
    await editable()

    expect(editor().getHTML()).toBe('<p>Hello there</p>')
  })

  test('keys are the page\'s again after five seconds without an answer', async () => {
    const { editor } = await selecting('<p>Hello there</p>', 5, 7000)

    expect(press('x').defaultPrevented).toBe(true)
    await wait(5100)

    expect(press('y').defaultPrevented).toBe(false)
    expect(editor().isEditable).toBe(false)
  }, 10000)

  test('after moving to another field, its keys are its own and nothing is typed here', async () => {
    const { editor } = await selecting()
    const other = document.body.appendChild(document.createElement('input'))

    press('x')
    other.focus()
    const there = press('y')
    await vi.waitFor(() => expect(editor().isEditable).toBe(true))
    await wait(20)

    expect(there.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(other)
    expect(editor().getHTML()).toBe('<p>Hello there</p>')
  })

  async function handedOver(act: (dom: HTMLElement) => void) {
    const mounted = await selecting()
    const keyboard = document.body.appendChild(document.createElement('input'))
    keyboard.focus()
    await new Promise<void>((resolve) => {
      new MutationObserver((_, observer) => {
        const dom = mounted.box.querySelector<HTMLElement>('.ProseMirror[contenteditable="true"]')
        if (dom) {
          observer.disconnect()
          dom.focus()
          document.getSelection()!.collapse(dom.querySelector('p')!.firstChild!, 5)
          act(dom)
          resolve()
        }
      }).observe(mounted.box, { subtree: true, childList: true, attributes: true })
    })
    return mounted
  }

  test('a key pressed as the page hands its focus to the new editor is typed once, at the caret, and saved', async () => {
    let held = false
    const { editor, editable, writes } = await handedOver(() => {
      held = press('x').defaultPrevented
    })
    await editable()

    expect(held).toBe(true)
    await vi.waitFor(() => expect(writes.at(-1)).toBe('<p>Hellox there</p>'))
    expect(editor().getHTML()).toBe('<p>Hellox there</p>')
    expect(press('y').defaultPrevented).toBe(false)
  })

  test('text the page types into the new editor as it hands over the focus is saved, and the next key follows it', async () => {
    const { editor, editable, writes } = await handedOver((dom) => {
      const text = dom.querySelector('p')!.firstChild as Text
      text.insertData(5, 'ab')
      document.getSelection()!.collapse(text, 7)
      press('c')
    })
    await editable()

    await vi.waitFor(() => expect(writes.at(-1)).toBe('<p>Helloabc there</p>'))
    expect(editor().getHTML()).toBe('<p>Helloabc there</p>')
  })

  test('text the page types as it hands over the focus is saved even when no key follows', async () => {
    const { editable, writes } = await handedOver((dom) => {
      const text = dom.querySelector('p')!.firstChild as Text
      text.insertData(5, 'ab')
      document.getSelection()!.collapse(text, 7)
    })
    await editable()

    await vi.waitFor(() => expect(writes.at(-1)).toBe('<p>Helloab there</p>'))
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
    expect(writes).toEqual([])
  })

  test.each([['later', 40], ['first', 0]])('only the text that was clicked takes them and the focus, not another field of the same component that is ready %s', async (_, latency) => {
    const other = await mountEditor('<p>Other</p>', { name: 'me too', disabled: true, props: { field: 'summary' } })
    const { box, editor, editable } = await selecting()
    const component = document.body.appendChild(document.createElement('div'))
    component.tabIndex = 0
    component.append(other.wrapper.element, box)
    component.focus()
    document.getSelection()!.collapse(editor().view.dom.querySelector('p')!.firstChild!, 5)
    api.latency.ms = latency
    await other.wrapper.setProps({ disabled: false })

    press('x')
    await editable()
    await vi.waitFor(() => expect(other.editor().isEditable).toBe(true))

    expect([editor().getHTML(), other.editor().getHTML()]).toEqual(['<p>Hellox there</p>', '<p>Other</p>'])
  })

  test('another admin typing meanwhile keeps their text too', async () => {
    const other = await mountEditor('<p>Hello there</p>', { name: 'other' })
    const { editor, editable } = await selecting()

    press('x')
    other.editor().commands.insertContentAt(end(other.editor()), '!')
    await editable()

    await vi.waitFor(() => expect([editor().getHTML(), other.editor().getHTML()]).toEqual(Array(2).fill('<p>Hellox there!</p>')))
  })
})

describe('CwaTipTapEditor: cursors (#435)', () => {
  test('sends its cursor inside the Yjs event while it has focus, and none once it loses it, with no selection events', async () => {
    const { editor } = await mountEditor()

    editor().view.focus()
    editor().commands.setTextSelection({ from: 2, to: 4 })
    await vi.waitFor(() => expect(yjsSent('tab-me').at(-1)?.data.cursor).toMatchObject({ anchor: expect.anything(), head: expect.anything() }))

    editor().view.dom.blur()
    editor().view.dom.dispatchEvent(new FocusEvent('focusout'))
    await vi.waitFor(() => expect(yjsSent('tab-me').at(-1)?.data.cursor).toBeNull())
    expect(realtime.sent.filter(sent => sent.event === 'selection')).toEqual([])
  })

  test('draws another admin\'s cursor only while that window is in the field', async () => {
    const mine = await mountEditor('<p>Hello there</p>', { name: 'me' })
    const theirs = await mountEditor('<p>Hello there</p>', { name: 'sam', editable: true })
    theirs.editor().view.focus()
    theirs.editor().commands.setTextSelection({ from: 2, to: 6 })
    await vi.waitFor(() => expect(yjsSent('tab-sam').at(-1)?.data.cursor).toBeTruthy())
    await wait(30)
    expect(carets()).toEqual([])

    mine.focused.value = [{ user: { id: '/users/sam', name: 'sam' }, name: 'sam', colour: '#c084fc', isSelf: false, clientIds: ['tab-sam'] }]
    await vi.waitFor(() => expect(carets()).toEqual(['sam']))
    expect(mine.editor().view.dom.querySelector('[data-remote-selection]')!.textContent).toBe('ello')

    mine.focused.value = []
    await vi.waitFor(() => expect(carets()).toEqual([]))
  })

  test('a cursor is drawn only for a window that has the field focused, never for another window of the same person', async () => {
    const mine = await mountEditor('<p>Hello there</p>', { name: 'me' })
    const theirs = await mountEditor('<p>Hello there</p>', { name: 'sam' })
    theirs.editor().view.focus()
    theirs.editor().commands.setTextSelection(3)
    await vi.waitFor(() => expect(yjsSent('tab-sam').at(-1)?.data.cursor).toBeTruthy())

    mine.focused.value = [{ user: { id: '/users/sam', name: 'sam' }, name: 'sam', colour: '#c084fc', isSelf: false, clientIds: ['tab-sam-other-window'] }]
    await wait(50)

    expect(carets()).toEqual([])
  })

  test('removes a cursor when that window leaves the editor', async () => {
    const mine = await mountEditor('<p>Hello there</p>', { name: 'me' })
    const theirs = await mountEditor('<p>Hello there</p>', { name: 'sam' })
    mine.focused.value = [{ user: { id: '/users/sam', name: 'sam' }, name: 'sam', colour: '#c084fc', isSelf: false, clientIds: ['tab-sam'] }]
    theirs.editor().view.focus()
    theirs.editor().commands.setTextSelection(3)
    await vi.waitFor(() => expect(carets()).toEqual(['sam']))

    theirs.editor().view.dom.blur()
    theirs.editor().view.dom.dispatchEvent(new FocusEvent('focusout'))

    await vi.waitFor(() => expect(carets()).toEqual([]))
  })
})

const STATE = `${LIVE}|html`

async function mountVersions({ live, draft, selected }: { live: string, draft?: string, selected: string }) {
  const stored = reactive<Record<string, string | null>>({ [LIVE]: live, ...(draft === undefined ? {} : { [DRAFT]: draft }) })
  const iri = ref(selected)
  const writes: [string, string | null | undefined][] = []
  const model = resourceModel(null)
  model.field.model = computed<string | null | undefined>({ get: () => stored[iri.value] ?? null, set: (value) => {
    writes.push([iri.value, value])
    stored[iri.value] = value ?? null
  } })
  const on = tab('me')
  realtime.current = { tab: on, cwa: {
    services: new CwaServices(),
    cwaFetch: { fetch: api.fetch },
    resources: {
      isNewResource: (iri: string) => iri === NEW_RESOURCE_IRI,
      getResourceTypeFromIri,
      getResource: (at: string) => computed(() => at in stored ? { data: { '@id': at, 'html': stored[at], '_metadata': {} } } : undefined),
      findPublishedComponentIri: (at: string) => computed(() => at === LIVE || DRAFT in stored ? LIVE : undefined),
      findDraftComponentIri: (at: string) => computed(() => at === DRAFT || DRAFT in stored ? DRAFT : undefined),
    },
  } }
  const wrapper = mount(CwaTipTapEditor, { props: { model: model.field as any, iri: selected, field: 'html', disabled: false }, attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => editorOf(wrapper)!
  const editable = () => vi.waitFor(() => expect([editor()?.isEditable, editor()?.isInitialized]).toEqual([true, true]), { timeout: 4000 })
  await editable()
  return {
    stored,
    writes,
    editor,
    editable,
    async show(at: string, disabled = false) {
      iri.value = at
      await wrapper.setProps({ iri: at, disabled })
    },
  }
}

describe('CwaTipTapEditor: a draft and its published version', () => {
  test('switching to the published version shows it at once and writes nothing, even with the draft\'s typing still settling, and switching back shows the draft (#532)', async () => {
    const { editor, editable, writes, stored, show } = await mountVersions({ live: '<p>Live</p>', draft: '<p>Draft</p>', selected: DRAFT })
    editor().commands.insertContentAt(6, ' typed')
    expect(writes).toEqual([[DRAFT, '<p>Draft typed</p>']])

    await show(LIVE)
    expect(editor().getHTML()).toBe('<p>Live</p>')
    await wait(1800)
    expect(editor().getHTML()).toBe('<p>Live</p>')

    await show(DRAFT)
    expect(editor().getHTML()).toBe('<p>Draft typed</p>')
    await editable()
    await wait(1800)
    expect(editor().getHTML()).toBe('<p>Draft typed</p>')
    expect(writes).toHaveLength(1)
    expect(stored).toEqual({ [LIVE]: '<p>Live</p>', [DRAFT]: '<p>Draft typed</p>' })
  }, 10_000)

  test('the published version of a drafted component is edited on its own: its typing is saved to it alone and reaches neither the draft\'s shared document nor its stored state (#532)', async () => {
    const { editor, editable, writes, show } = await mountVersions({ live: '<p>Live</p>', draft: '<p>Draft</p>', selected: LIVE })
    expect(api.fetch).not.toHaveBeenCalled()
    expect(yjsSent()).toEqual([])

    editor().commands.insertContentAt(5, ' typed')
    await wait(1800)
    expect(writes).toEqual([[LIVE, '<p>Live typed</p>']])
    expect(api.fetch).not.toHaveBeenCalled()
    expect(yjsSent()).toEqual([])

    await show(DRAFT)
    await editable()
    await wait(1800)
    expect(editor().getHTML()).toBe('<p>Draft</p>')
    expect(writes).toHaveLength(1)
  }, 10_000)

  test('while the draft\'s shared document loads after switching back, nothing can be typed into the published text still being replaced (#532)', async () => {
    const { editor, show } = await mountVersions({ live: '<p>Live</p>', draft: '<p>Draft</p>', selected: LIVE })
    api.latency.ms = 50

    await show(DRAFT)

    expect([editor().getHTML(), editor().isEditable]).toEqual(['<p>Draft</p>', false])
  })

  test('a read-only editor follows its component to a draft made elsewhere and back (#532)', async () => {
    const { editor, stored, show } = await mountVersions({ live: '<p>Live</p>', selected: LIVE })
    await show(LIVE, true)

    stored[DRAFT] = '<p>Draft</p>'
    await show(DRAFT, true)
    expect(editor().getHTML()).toBe('<p>Draft</p>')

    Reflect.deleteProperty(stored, DRAFT)
    await show(LIVE, true)
    expect(editor().getHTML()).toBe('<p>Live</p>')
  })

  test.each([
    ['selected again at once', async ({ show }: Awaited<ReturnType<typeof mountVersions>>) => {
      await show(LIVE, true)
      await show(LIVE)
    }],
    ['still selected', async ({ show }: Awaited<ReturnType<typeof mountVersions>>) => {
      await show(LIVE)
    }],
  ])('a deleted draft never comes back from the shared document when its component is %s, even if the published text was typed on the way to it (#542)', async (_, reselect) => {
    const versions = await mountVersions({ live: '<p>Live</p>', draft: '<p>Live!</p>', selected: DRAFT })
    const { editor, editable, writes, stored } = versions
    editor().commands.deleteRange({ from: 5, to: 6 })
    editor().commands.insertContentAt(5, ' draft')
    expect(writes.map(([, value]) => value)).toEqual(['<p>Live</p>', '<p>Live draft</p>'])

    Reflect.deleteProperty(stored, DRAFT)
    await reselect(versions)
    await editable()
    await wait(1800)

    expect(editor().getHTML()).toBe('<p>Live</p>')
    expect(writes).toHaveLength(2)
    expect(stored).toEqual({ [LIVE]: '<p>Live</p>' })
  }, 10_000)

  test('a deleted draft never comes back from a stored state written while its first save was still on its way (#542)', async () => {
    api.store(LIVE, '<p>Live</p>', doc => (doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).insert(1, [new Y.XmlText(' draft')]))
    const { editor, editable, writes, stored, show } = await mountVersions({ live: '<p>Live</p>', draft: '<p>Live draft</p>', selected: DRAFT })
    expect(api.items.get(STATE)!.htmlHash).toBe(htmlHash('<p>Live</p>'))

    Reflect.deleteProperty(stored, DRAFT)
    await show(LIVE, true)
    await vi.waitFor(() => expect(api.items.get(STATE)!.htmlHash).toBe(htmlHash('<p>Live draft</p>')))
    await show(LIVE)
    await editable()
    await wait(1800)

    expect(editor().getHTML()).toBe('<p>Live</p>')
    expect(writes).toEqual([])
  }, 10_000)

  test('publishing a draft keeps its shared document, with typing not saved yet (#542)', async () => {
    const { editor, editable, stored, show } = await mountVersions({ live: '<p>Live</p>', draft: '<p>Draft</p>', selected: DRAFT })
    const doc = docOf(editor())
    editor().commands.insertContentAt(6, ' unsaved')

    stored[DRAFT] = '<p>Draft</p>'
    stored[LIVE] = '<p>Draft</p>'
    Reflect.deleteProperty(stored, DRAFT)
    await show(LIVE, true)
    await show(LIVE)
    await editable()

    expect(docOf(editor())).toBe(doc)
    expect(editor().getHTML()).toBe('<p>Draft unsaved</p>')
  })
})

describe('CwaTipTapEditor: joining another window that has just typed', () => {
  async function joinAfterTyping() {
    const typing = await mountEditor('<p>Hello there</p>', { name: 'you' })
    typing.editor().commands.insertContentAt(end(typing.editor()), ' world')
    await wait(50)
    const joining = await mountEditor(typing.stored.value, { name: 'sam', disabled: true })
    joining.lastWrite.value = typing.tab.clientId
    realtime.delayMs = 1000
    await joining.wrapper.setProps({ disabled: false })
    return { typing, joining }
  }

  test('whose Yjs answer is slow to arrive, never applies that typing a second time', async () => {
    const { typing, joining } = await joinAfterTyping()
    await vi.waitFor(() => expect(joining.editor().isEditable).toBe(true), { timeout: 4000 })
    await wait(3000)

    expect([typing.editor().getHTML(), joining.editor().getHTML()]).toEqual(['<p>Hello there world</p>', '<p>Hello there world</p>'])
  }, 10_000)

  test('whose Yjs answer is slow to arrive, can be typed into as soon as the shared document has loaded', async () => {
    const { joining } = await joinAfterTyping()
    await wait(300)

    expect(joining.editor().isEditable).toBe(true)
  }, 10_000)
})

describe('CwaTipTapEditor: saved HTML while another window is present but not heard over Yjs yet (#605)', () => {
  test('a window that is present with no shared document for this field, as one editing the published version beside a draft, never holds the HTML back for good, and nothing older is saved over it', async () => {
    api.store(LIVE, '<p>Older</p>')
    tab('sam')
    const { editor, writes } = await mountEditor('<p>Hello</p>')
    await wait(2500)
    expect([editor().getHTML(), writes]).toEqual(['<p>Older</p>', []])

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Hello</p>'), { timeout: 5000 })
    await wait(1800)

    expect(writes).toEqual([])
    expect(api.items.get(`${LIVE}|html`)).toMatchObject({ htmlHash: htmlHash('<p>Hello</p>') })
  }, 15_000)

  test('typing while the HTML waits for an answer is kept, and saved with that HTML once it is applied', async () => {
    api.store(LIVE, '<p>Older</p>')
    tab('sam')
    const { editor, writes } = await mountEditor('<p>Hello</p>')

    editor().commands.insertContentAt(end(editor()), '!')
    await wait(2500)
    expect(writes).toEqual([])

    await vi.waitFor(() => expect(['<p>Hello!</p>', '<p>!Hello</p>']).toContain(editor().getHTML()), { timeout: 5000 })
    expect(writes).toEqual([editor().getHTML()])
  }, 15_000)

  test('a save another window made before its first Yjs message arrived is never applied a second time', async () => {
    const mine = await mountEditor('<p>Hello</p>', { name: 'me' })
    realtime.delayMs = 1000
    const theirs = await mountEditor('<p>Hello</p>', { name: 'sam' })

    theirs.editor().commands.insertContentAt(end(theirs.editor()), ' world')
    mine.lastWrite.value = theirs.tab.clientId
    mine.stored.value = theirs.stored.value
    await wait(2500)

    expect([mine.editor().getHTML(), theirs.editor().getHTML()]).toEqual(['<p>Hello world</p>', '<p>Hello world</p>'])
  }, 10_000)

  test('typing while waiting for that window\'s answer is saved as soon as it answers', async () => {
    const mine = await mountEditor('<p>Hello</p>', { name: 'me' })
    realtime.delayMs = 1000
    const theirs = await mountEditor('<p>Hello</p>', { name: 'sam' })
    theirs.editor().commands.insertContentAt(end(theirs.editor()), ' world')
    mine.lastWrite.value = theirs.tab.clientId
    mine.stored.value = theirs.stored.value
    await nextTick()

    mine.editor().commands.insertContentAt(1, 'Oh ')
    expect(mine.writes).toEqual([])
    await wait(2500)

    expect(mine.editor().getHTML()).toBe('<p>Oh Hello world</p>')
    expect(mine.writes.length).toBeGreaterThan(0)
    expect(mine.writes.filter(write => !write?.startsWith('<p>Oh Hello'))).toEqual([])
  }, 10_000)

  test('the saver never saves its document over saved HTML still waiting for an answer', async () => {
    const { editor, writes, stored, saving } = await mountEditor('<p>Hello</p>')
    await wait(100)
    tab('sam')
    stored.value = '<p>From outside</p>'
    await nextTick()
    saving.value = true
    await nextTick()
    saving.value = false
    await wait(2000)
    expect(writes).toEqual([])

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>From outside</p>'), { timeout: 5000 })
    expect(writes).toEqual([])
  }, 15_000)
})

describe('CwaTipTapEditor: another window\'s save turning the component into a draft (#606)', () => {
  async function selectedThroughTheComponent(at: { iri: string, selected?: string }, drafts: Record<string, string>) {
    const model = resourceModel('<p>Hello there</p>')
    const on = tab('you')
    const currentIri = ref(at.selected)
    const cwa = {
      ...cwaFor(model),
      resources: { ...cwaFor(model).resources, findPublishedComponentIri: (iri: string) => computed(() => drafts[iri]) },
      admin: { isEditing: true, resourceStackManager: { currentIri, forcePublishedVersion: ref(), redrawFocus: vi.fn() } },
    }
    realtime.current = { tab: on, cwa }
    realtime.model = model.field
    const Component = defineComponent({
      props: { iri: { type: String, required: true } },
      setup(props) {
        const { disableEditor, resourceModel: field } = useCwaHtmlField(toRef(props, 'iri'))
        return () => h(CwaTipTapEditor, { model: field as any, iri: props.iri, field: 'html', disabled: disableEditor.value })
      },
    })
    const wrapper = mount(Component, { props: { iri: at.iri }, attachTo: document.body })
    mounted.push(wrapper)
    const editor = () => editorOf(wrapper.findComponent(CwaTipTapEditor))!
    await vi.waitFor(() => expect(editor()?.isInitialized).toBe(true))
    return { ...model, wrapper, currentIri, tab: on, editor }
  }

  async function focusedWithSomeoneTyping(drafts: Record<string, string>, iri = LIVE) {
    const you = await selectedThroughTheComponent({ iri }, drafts)
    document.getSelection()!.collapse(you.editor().view.dom.querySelector('p')!.firstChild!, 11)
    you.currentIri.value = iri
    await vi.waitFor(() => expect([you.editor().isEditable, you.editor().isFocused]).toEqual([true, true]), { timeout: 4000 })
    const sam = await mountEditor('<p>Hello there</p>', { name: 'sam', disabled: true })
    await sam.wrapper.setProps({ disabled: false })
    await vi.waitFor(() => expect(sam.editor().isEditable).toBe(true), { timeout: 4000 })
    sam.editor().commands.insertContentAt(1, 'Oh ')
    await vi.waitFor(() => expect(you.editor().getHTML()).toBe('<p>Oh Hello there</p>'))
    return { you, sam }
  }

  test('keeps the editor, its focus and its caret while the selection moves to the draft before the component on the page does', async () => {
    const { you } = await focusedWithSomeoneTyping({ [DRAFT]: LIVE })
    const shown = you.editor()

    you.currentIri.value = DRAFT
    await wait(30)
    await you.wrapper.setProps({ iri: DRAFT })
    await wait(30)

    expect(you.editor()).toBe(shown)
    expect([shown.isEditable, shown.isFocused, shown.state.selection.from]).toEqual([true, true, 15])
  }, 10_000)

  test('a conflict raised while the selection catches up is still resolved for you', async () => {
    const { you } = await focusedWithSomeoneTyping({ [DRAFT]: LIVE })
    const keep = vi.fn()
    const accept = vi.fn()

    you.currentIri.value = DRAFT
    await nextTick()
    you.held.value = { user: { id: '/users/sam', name: 'Sam', isSelf: false }, name: 'Sam', value: '<p>Theirs</p>', accept, keep }
    await wait(30)
    await you.wrapper.setProps({ iri: DRAFT })
    await wait(30)

    expect([keep.mock.calls.length, accept.mock.calls.length]).toEqual([1, 0])
  }, 10_000)

  test('keeps the editor while the component on the page moves to the live version that another admin\'s publish made, before the selection does', async () => {
    const drafts = reactive<Record<string, string>>({ [DRAFT]: LIVE })
    const { you } = await focusedWithSomeoneTyping(drafts, DRAFT)
    const shown = you.editor()

    Reflect.deleteProperty(drafts, DRAFT)
    await you.wrapper.setProps({ iri: LIVE })
    await wait(30)

    expect(you.editor()).toBe(shown)
    expect([shown.isEditable, shown.isFocused]).toEqual([true, true])
  }, 10_000)
})

type Window = Awaited<ReturnType<typeof mountEditor>>

const OLD = '<p>An old version</p>'

const orders = {
  'the text first': [(on: Window, html?: string) => on.viewed.value = html, (on: Window, html?: string) => on.readOnly.value = html !== undefined],
  'the flag first': [(on: Window, html?: string) => on.readOnly.value = html !== undefined, (on: Window, html?: string) => on.viewed.value = html],
}

function view(on: Window, html: string, order: keyof typeof orders = 'the flag first') {
  orders[order].forEach(change => change(on, html))
  return nextTick()
}

function leave(on: Window) {
  on.viewed.value = undefined
  on.readOnly.value = false
  return nextTick()
}

function editableAgain(on: Window) {
  return vi.waitFor(() => expect([on.editor().isEditable, on.editor().isInitialized]).toEqual([true, true]), { timeout: 4000 })
}

function land(on: Window, html: string, version: number, writer?: string) {
  on.lastWrite.value = undefined
  on.version.value = version
  on.stored.value = html
  on.lastWrite.value = writer
  return nextTick()
}

describe('CwaTipTapEditor: saved HTML while people edit together', () => {
  const writers: [string, (saver: Window, other: Window) => string | undefined][] = [
    ['this window', saver => saver.tab.clientId],
    ['the other window', (_, other) => other.tab.clientId],
    ['someone else', () => 'someone-else'],
    ['nobody, as after a refused save', () => undefined],
  ]
  const forms: [string, string][] = [
    ['an older save', '<p>A Hello</p>'],
    ['a save the API reworded', '<p>A <em>Hello</em> typed</p>'],
    ['other words', '<p>Theirs</p>'],
  ]
  const landings = writers.flatMap(([by, writer]) => forms.map(([form, html]) => [form, by, html, writer] as const))

  test.each(landings)('%s naming %s never changes the text, and the text goes out again', async (_, __, html, writer) => {
    const [saver, other] = await pair('<p>Hello</p>')
    saver.editor().commands.insertContentAt(1, 'A ')
    await vi.waitFor(() => expect(other.editor().getText()).toBe('A Hello'))
    other.editor().commands.insertContentAt(end(other.editor()), ' typed')
    await vi.waitFor(() => expect(saver.editor().getText()).toBe('A Hello typed'))

    await Promise.all([saver, other].map(on => land(on, html, 7, writer(saver, other))))
    await wait(1200)
    expect([saver, other].map(on => on.editor().getHTML())).toEqual(Array(2).fill('<p>A Hello typed</p>'))

    await vi.waitFor(() => expect(saver.stored.value).toBe('<p>A Hello typed</p>'), { timeout: 3000 })
  }, 10_000)

  test.each(writers)('HTML that already holds the other window\'s words, saved by %s and here before they are, adds them once', async (_, writer) => {
    const [saver, other] = await pair('<p>Hello</p>')
    realtime.delayMs = 1500
    other.editor().commands.insertContentAt(end(other.editor()), ' typed')

    await land(saver, '<p>Hello typed</p>', 7, writer(saver, other))
    await wait(2500)

    expect([saver, other].map(on => on.editor().getHTML())).toEqual(Array(2).fill('<p>Hello typed</p>'))
  }, 10_000)

  test('an older save landing after the other window left changes nothing, and once the text is saved an outside change is taken again', async () => {
    const [saver, other] = await pair('<p>Hello</p>')
    other.editor().commands.insertContentAt(end(other.editor()), ' typed')
    await vi.waitFor(() => expect(saver.editor().getText()).toBe('Hello typed'))
    other.tab.live = false
    await wait(50)

    await land(saver, '<p>Hello ty</p>', 7, other.tab.clientId)
    await wait(200)
    expect(saver.editor().getHTML()).toBe('<p>Hello typed</p>')
    await vi.waitFor(() => expect(saver.stored.value).toBe('<p>Hello typed</p>'), { timeout: 3000 })

    saver.saving.value = true
    saver.editor().commands.insertContentAt(end(saver.editor()), '!')
    await wait(1800)
    await land(saver, '<p>Hello ty</p>', 8, other.tab.clientId)
    await wait(100)
    expect(saver.editor().getHTML()).toBe('<p>Hello typed!</p>')
    await vi.waitFor(() => expect(saver.stored.value).toBe('<p>Hello typed!</p>'), { timeout: 3000 })

    saver.saving.value = false
    await wait(1800)
    await land(saver, '<p>From outside</p>', 9)
    await vi.waitFor(() => expect(saver.editor().getHTML()).toBe('<p>From outside</p>'))
  }, 15_000)

  test.each(['saves for everyone', 'does not'])('a restored text that comes once this window is editing again reaches everyone, when it %s', async (which) => {
    const [saver, other] = await pair('<p>Hello</p>')
    const [here, there] = which === 'does not' ? [other, saver] : [saver, other]

    here.restored.value = { html: OLD, at: Date.now() }
    await land(here, OLD, 7)
    await land(there, OLD, 7)

    await vi.waitFor(() => expect([here, there].map(on => on.editor().getHTML())).toEqual([OLD, OLD]))
    await wait(2000)
    expect([here.stored.value, there.stored.value]).toEqual([OLD, OLD])
  }, 10_000)

  test('an older save by the other window, landing before the window that restored a text edits again, does not undo the restore', async () => {
    const [here, other] = await pair('<p>Hello</p>')
    await wait(1800)
    await view(here, OLD)
    here.restored.value = { html: OLD, at: Date.now() }
    here.stored.value = OLD
    await leave(here)

    await land(here, '<p>Hello</p>', 8, other.tab.clientId)
    await editableAgain(here)
    await wait(4000)

    expect([here, other].map(on => on.editor().getHTML())).toEqual([OLD, OLD])
  }, 15_000)
})

describe('CwaTipTapEditor: a save the API stores in its own form', () => {
  const tidied: [string, string, (html: string) => string, string][] = [
    ['a line break written another way', '<p>Hello<br>you</p>', html => html.replace('<br>', '<br />'), '<p>A Hello<br>you typed since</p>'],
    ['quotes written another way', '<p>Hello "you"</p>', html => html.replaceAll('"', '&#34;'), '<p>A Hello "you" typed since</p>'],
    ['a non-breaking space written another way', '<p>Hello&nbsp;you</p>', html => html.replace('&nbsp;', '\u00A0'), '<p>A Hello&nbsp;you typed since</p>'],
    ['a language dropped', '<p>Hello <span lang="fr">toi</span> you</p>', html => html.replace(' lang="fr"', ''), '<p>A Hello <span lang="fr">toi</span> you typed since</p>'],
    ['nothing changed', '<p>Hello you</p>', html => html, '<p>A Hello you typed since</p>'],
  ]

  test.each(tidied)('keeps what the other admin typed while it was on its way: %s', async (_, html, tidy, both) => {
    const [saver, other] = await pair(html)
    saver.editor().commands.insertContentAt(1, 'A ')
    const sent = saver.stored.value!
    await vi.waitFor(() => expect(other.editor().getText()).toContain('A Hello'))
    other.editor().commands.insertContentAt(end(other.editor()), ' typed since')
    await vi.waitFor(() => expect(saver.editor().getText()).toContain('typed since'))

    await land(saver, tidy(sent), 7, saver.tab.clientId)
    await land(other, tidy(sent), 7, saver.tab.clientId)

    await vi.waitFor(() => expect([saver, other].map(on => on.editor().getHTML())).toEqual([both, both]))
    await vi.waitFor(() => expect(saver.stored.value).toBe(both), { timeout: 3000 })
  }, 10_000)

  test.each(tidied)('keeps what this window typed while it was on its way: %s', async (_, html, tidy, both) => {
    const [saver, other] = await pair(html)
    saver.editor().commands.insertContentAt(1, 'A ')
    const sent = saver.stored.value!
    saver.editor().commands.insertContentAt(end(saver.editor()), ' typed since')

    await land(saver, tidy(sent), 7, saver.tab.clientId)

    await vi.waitFor(() => expect([saver, other].map(on => on.editor().getHTML())).toEqual([both, both]))
  }, 10_000)

  test.each(tidied)('keeps a long run of typing done while a slow save was on its way: %s', async (_, html, tidy) => {
    const [saver, other] = await pair(html)
    saver.editor().commands.insertContentAt(1, 'A ')
    const sent = saver.stored.value!
    const typed = ' and a lot more typed since'
    for (const key of typed) {
      saver.editor().commands.insertContentAt(end(saver.editor()), key)
    }

    await land(saver, tidy(sent), 7, saver.tab.clientId)
    await wait(300)

    expect([saver, other].map(on => on.editor().getText().endsWith(typed))).toEqual([true, true])
  }, 10_000)

  test('the same form coming back again, as a publish does, deletes nothing typed after it', async () => {
    const [saver, other] = await pair('<p>Hello<br>you</p>')
    saver.editor().commands.insertContentAt(1, 'A ')
    const stored = saver.stored.value!.replace('<br>', '<br />')
    await land(saver, stored, 7, saver.tab.clientId)
    other.editor().commands.insertContentAt(end(other.editor()), ' typed since')
    await vi.waitFor(() => expect(saver.editor().getText()).toContain('typed since'))

    await land(saver, stored, 8, saver.tab.clientId)
    await wait(300)

    expect([saver, other].map(on => on.editor().getHTML())).toEqual(Array(2).fill('<p>A Hello<br>you typed since</p>'))
  }, 10_000)

  test('an answer that comes while the field still shows what was typed after it repeats nothing', async () => {
    const [saver, other] = await pair('<p>Hello you</p>')
    saver.editor().commands.insertContentAt(1, 'A ')
    const sent = saver.stored.value!
    saver.editor().commands.insertContentAt(end(saver.editor()), ' typed')
    saver.shown.value = saver.stored.value!
    await vi.waitFor(() => expect(other.editor().getText()).toBe('A Hello you typed'))
    other.editor().commands.insertContentAt(1, 'B ')
    await vi.waitFor(() => expect(saver.editor().getText()).toBe('B A Hello you typed'))

    saver.lastWrite.value = undefined
    saver.version.value = 7
    saver.lastWrite.value = saver.tab.clientId
    saver.shown.value = saver.shown.value.replace('typed', 'type')
    saver.stored.value = sent
    saver.lastWrite.value = saver.tab.clientId
    await wait(300)

    expect([saver, other].map(on => on.editor().getText())).toEqual(Array(2).fill('B A Hello you typed'))
  }, 10_000)

  test('resetting a field alone still puts the saved text back', async () => {
    const on = await mountEditor('<p>Hello you</p>')
    on.editor().commands.insertContentAt(1, 'A ')
    const sent = on.stored.value!
    await land(on, sent, 7, on.tab.clientId)
    on.editor().commands.insertContentAt(1, 'unsaved ')
    await nextTick()

    on.stored.value = sent
    await wait(300)

    expect(on.editor().getHTML()).toBe('<p>A Hello you</p>')
  })
})

describe('CwaTipTapEditor: while an earlier version is viewed', () => {
  test.each(Object.keys(orders) as (keyof typeof orders)[])('with %s, the old text is shown read-only and never reaches the other windows or the stored state', async (order) => {
    const [viewer, other] = await pair('<p>Hello</p>')
    await wait(1800)
    const writes = api.writes().length
    const changed = vi.fn()
    docOf(viewer.editor()).on('update', changed)

    await view(viewer, OLD, order)
    expect(changed).not.toHaveBeenCalled()
    expect([viewer.editor().getHTML(), viewer.editor().isEditable]).toEqual([OLD, false])
    await wait(1800)

    expect(other.editor().getHTML()).toBe('<p>Hello</p>')
    expect([viewer.writes, other.writes, api.writes().length]).toEqual([[], [], writes])
  }, 10_000)

  test('going back within three seconds shows the current text and saves nothing', async () => {
    const on = await mountEditor('<p>Hello</p>')

    await view(on, OLD)
    await leave(on)
    expect(on.editor().getHTML()).toBe('<p>Hello</p>')
    await editableAgain(on)
    await wait(1800)

    expect([on.editor().getHTML(), on.writes, on.stored.value]).toEqual(['<p>Hello</p>', [], '<p>Hello</p>'])
  }, 10_000)

  test('what another admin types meanwhile is there on going back', async () => {
    const [viewer, other] = await pair('<p>Hello</p>')
    await view(viewer, OLD)

    other.editor().commands.insertContentAt(6, ' world')
    await wait(100)
    expect(viewer.editor().getHTML()).toBe(OLD)
    await land(viewer, '<p>Hello world</p>', 2, other.tab.clientId)
    await leave(viewer)
    await editableAgain(viewer)
    await wait(1800)

    expect([viewer.editor().getHTML(), other.editor().getHTML()]).toEqual(['<p>Hello world</p>', '<p>Hello world</p>'])
    expect(viewer.writes).toEqual([])
  }, 10_000)

  test('the same field shown twice on the page leaves the shared document in both places', async () => {
    const [viewer, other] = await pair('<p>Hello</p>')
    const second = await mountEditor('<p>Hello</p>', { sameTabAs: viewer })

    viewer.viewed.value = second.viewed.value = OLD
    viewer.readOnly.value = second.readOnly.value = true
    await wait(100)

    expect([viewer.editor().getHTML(), second.editor().getHTML(), other.editor().getHTML()]).toEqual([OLD, OLD, '<p>Hello</p>'])
    expect(yjsSent(viewer.tab.clientId).filter(sent => sent.data.bye)).toHaveLength(1)
  })

  test('a document still open just after deselecting is never stored as the old text, even when storing it has to be tried again', async () => {
    const viewer = await mountEditor('<p>Hello</p>')
    await wait(1800)
    const working = api.fetch.getMockImplementation()!
    api.fetch.mockImplementation(async () => {
      throw new Error('offline')
    })
    viewer.editor().commands.insertContentAt(6, ` ${'long '.repeat(3000)}`)
    await wait(50)
    await viewer.wrapper.setProps({ disabled: true })
    await view(viewer, OLD)
    api.fetch.mockImplementation(working)
    await wait(2500)

    expect(api.writes().map(([, options]) => options!.body.htmlHash)).not.toContain(htmlHash(OLD))
  }, 10_000)

  test('viewed while the editor is still loading, it never opens the shared document', async () => {
    const on = await mountEditor('<p>Hello</p>', { disabled: true })
    api.latency.ms = 50
    await on.wrapper.setProps({ disabled: false })

    await view(on, OLD)
    await wait(300)

    expect([on.editor().getHTML(), on.editor().isEditable, on.writes, yjsSent()]).toEqual([OLD, false, [], []])
  })

  test('going back leaves the focus where it was, so a phone keeps its keyboard closed', async () => {
    const on = await mountEditor('<p>Hello</p>')
    on.editor().view.dom.blur()

    await view(on, OLD)
    await leave(on)
    await editableAgain(on)
    await wait(50)

    expect(document.activeElement).toBe(document.body)
  })
})

describe('CwaTipTapEditor: an earlier version restored while others edit', () => {
  async function typedTwice() {
    const [saver, other] = await pair('<p>Hello</p>')
    saver.editor().commands.insertContentAt(6, ' A')
    await land(saver, '<p>Hello A</p>', 5, saver.tab.clientId)
    saver.editor().commands.insertContentAt(8, 'B')
    await land(saver, '<p>Hello AB</p>', 6, saver.tab.clientId)
    await land(other, '<p>Hello AB</p>', 6, saver.tab.clientId)
    await vi.waitFor(() => expect(other.editor().getHTML()).toBe('<p>Hello AB</p>'))
    return [saver, other] as const
  }

  test('this window\'s own save arriving late is still its own, whether its public copy, which names no writer, comes after or before the one that does', async () => {
    const [saver] = await typedTwice()

    await land(saver, '<p>Hello A</p>', 5)
    await wait(1300)
    expect(saver.editor().getHTML()).toBe('<p>Hello AB</p>')

    await land(saver, '<p>Hello AB</p>', 6)
    saver.editor().commands.insertContentAt(9, 'C')
    await wait(1200)
    await land(saver, '<p>Hello A</p>', 7)
    await wait(400)
    await land(saver, '<p>Hello A</p>', 7, saver.tab.clientId)
    await wait(3000)
    expect([saver.editor().getHTML(), saver.stored.value]).toEqual(['<p>Hello ABC</p>', '<p>Hello ABC</p>'])
  }, 15_000)

  test('a conflict with another window\'s save keeps this window\'s text for good', async () => {
    const [saver, other] = await typedTwice()
    saver.lastWrite.value = other.tab.clientId
    saver.version.value = 7

    saver.held.value = { name: 'Sam', value: '<p>Theirs</p>', accept: vi.fn(), keep: vi.fn() }
    await wait(1500)

    expect(saver.editor().getHTML()).toBe('<p>Hello AB</p>')
  })

  test.each([['this window had saved earlier', '<p>Hello A</p>'], ['new to this window', '<p>Hello ABC</p>']])('another window\'s live save, whose public copy comes first and names no writer, never undoes that window\'s newer typing: text %s', async (_, saved) => {
    const [saver, other] = await typedTwice()
    other.editor().commands.insertContentAt(9, 'CD')
    await vi.waitFor(() => expect(saver.editor().getHTML()).toBe('<p>Hello ABCD</p>'))

    await wait(1300)
    await land(saver, saved, 7)
    await wait(400)
    await land(saver, saved, 7, other.tab.clientId)
    await wait(3000)

    expect([saver.editor().getHTML(), other.editor().getHTML(), saver.stored.value]).toEqual(Array(3).fill('<p>Hello ABCD</p>'))
  }, 10_000)

  async function rejoin(otherId: number, third = false) {
    const [restorer, other] = await pair('<p>Hello</p>')
    third && await mountEditor('<p>Hello</p>', { name: 'third' })
    await wait(1800)
    await view(restorer, OLD)
    docOf(other.editor()).clientID = otherId
    other.editor().commands.insertContentAt(6, ' typed')
    await wait(20)
    third && await land(other, OLD, 7)
    restorer.restored.value = { html: OLD, at: Date.now() }
    restorer.stored.value = OLD
    await leave(restorer)
    await editableAgain(restorer)
    return [restorer, other] as const
  }

  test.each([['saves for everyone', 4294967295], ['does not', 1]])('the window that restored it is back before the others hear of it, and %s: everyone gets it once', async (_, otherId) => {
    const [restorer, other] = await rejoin(otherId)
    await wait(300)

    await land(other, OLD, 7)
    await wait(3500)

    expect([restorer.editor().getHTML(), other.editor().getHTML()]).toEqual([OLD, OLD])
    expect([restorer.stored.value, other.stored.value]).toEqual([OLD, OLD])
  }, 15_000)

  test.each([['saves for everyone', 4294967295], ['does not', 1]])('typing straight after restoring is kept, once, in the restored text, when that window %s', async (_, otherId) => {
    const [restorer, other] = await rejoin(otherId)
    await land(other, OLD, 7)
    await wait(200)

    restorer.editor().commands.insertContentAt(1, 'New: ')
    await wait(4000)

    expect([restorer.editor().getHTML(), other.editor().getHTML()]).toEqual(Array(2).fill('<p>New: An old version</p>'))
  }, 15_000)

  test('typing straight after restoring is kept once when two others are editing and heard of the restore first', async () => {
    const [restorer, other] = await rejoin(1, true)

    restorer.editor().commands.insertContentAt(1, 'New: ')
    await wait(4000)

    expect([restorer.editor().getHTML(), other.editor().getHTML()]).toEqual(Array(2).fill('<p>New: An old version</p>'))
  }, 15_000)

  test.each([['selected again', true], ['first selected long after', false]])('once restored, the component %s joins what another admin is typing and takes none of it away', async (_, again) => {
    const [restorer, other] = await pair('<p>Hello</p>')
    await wait(1800)
    docOf(other.editor()).clientID = 4294967295
    await restorer.wrapper.setProps({ disabled: true })
    restorer.restored.value = { html: '<p>Hello</p>', at: again ? Date.now() : Date.now() - 60_000 }
    if (again) {
      await restorer.wrapper.setProps({ disabled: false })
      await editableAgain(restorer)
      await restorer.wrapper.setProps({ disabled: true })
    }
    await wait(3200)
    other.editor().commands.insertContentAt(6, ' typed')
    await wait(20)

    await restorer.wrapper.setProps({ disabled: false })
    await editableAgain(restorer)
    await wait(1800)

    expect([restorer.editor().getHTML(), other.editor().getHTML()]).toEqual(['<p>Hello typed</p>', '<p>Hello typed</p>'])
  }, 20_000)

  test('restored with nobody else there, it wins over a stored state that holds newer typing', async () => {
    api.store(LIVE, OLD, doc => (doc.getXmlFragment(FIELD).get(0) as Y.XmlElement).insert(1, [new Y.XmlText(' typed')]))
    const on = await mountEditor(OLD, { disabled: true })
    on.restored.value = { html: OLD, at: Date.now() - 60_000 }

    await on.wrapper.setProps({ disabled: false })
    await editableAgain(on)
    await wait(1800)

    expect([on.editor().getHTML(), on.writes]).toEqual([OLD, []])
  }, 10_000)
})
