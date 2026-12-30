import { afterEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, nextTick, ref } from 'vue'
import type { Editor } from '@tiptap/core'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaRealtime } from '#imports'
import { useCwa } from '#imports'
import { NEW_RESOURCE_IRI } from '#cwa/storage/stores/resources/state'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { decodeMessage } from '../co-editing/protocol'
import { editorSessions as sessions } from '../../../test/utils/editor-session'
import { editorOf, isShared, readOnly, wait } from '../../../test/utils/editor-field'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('../co-editing/text-session', async original => ({ ...await original<typeof import('../co-editing/text-session')>(), useTextSession: (await import('../../../test/utils/editor-session')).editorSessions.useTextSession }))
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => true, on: () => () => {} }))

const LIVE = '/component/html_contents/room-live'
const DRAFT = '/component/html_contents/room-draft'
const TEXT = `${LIVE}#html`
const mounted: VueWrapper[] = []
const writes: [string, string | null | undefined][] = []

const live = (html = '<p>Hello there</p>', version = 1) => ({ '@id': LIVE, '@type': 'HtmlContent', html, '_metadata': { persisted: true, version, publishable: { published: true } } })
const draft = (html = '<p>Hello there</p>', version = 1) => ({ '@id': DRAFT, '@type': 'HtmlContent', html, 'publishedResource': LIVE, '_metadata': { persisted: true, version, publishable: { published: false } } })
const store = (resource: object) => useCwa().resourcesManager.storeResource({ resource: resource as never })

function model(iri: () => string) {
  const $cwa = useCwa()
  return {
    model: computed<string | null | undefined>({ get: () => $cwa.resources.getResource(iri()).value?.data?.html, set: value => writes.push([iri(), value]) }),
    remoteChange: computed(() => undefined),
    focusedBy: computed(() => []),
    focusListeners: { onFocusin: vi.fn(), onFocusout: vi.fn(), onPointerdown: vi.fn() },
    state: computed(() => ({ status: 'idle', waiting: false, slow: false })),
    editorKey: { iri, field: 'html' },
    readOnly: computed(() => false),
  }
}

async function editing(iri: string, html = '<p>Hello there</p>') {
  sessions.seeds[TEXT] = html
  const shown = ref(iri)
  const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => shown.value) as never, iri, field: 'html' }, attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => editorOf(wrapper)!
  await vi.waitFor(() => expect([isShared(editor()), editor()?.isEditable]).toEqual([true, true]), { timeout: 4000 })
  const moveTo = async (next: string) => {
    shown.value = next
    await wrapper.setProps({ iri: next })
  }
  return { wrapper, editor, moveTo, fake: sessions.last() }
}

afterEach(() => {
  writes.length = 0
  useCwa().admin.resourceStackManager.forcePublishedVersion.value = undefined
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  ;[DRAFT, LIVE, NEW_RESOURCE_IRI].forEach(iri => useCwa().resourcesManager.removeResource({ resource: iri } as never))
  sessions.reset()
  document.body.innerHTML = ''
})

describe('CwaTipTapEditor: one room per text', () => {
  test.each([
    ['a Publish moves it from the draft to the published version', DRAFT, LIVE],
    ['the first save makes the draft and the page moves to it', LIVE, DRAFT],
  ])('a window typing when %s keeps one editor on one join, its caret unmoved and its words in the text', async (_, from, to) => {
    store(live())
    from === DRAFT && store(draft())
    const { editor, moveTo, fake } = await editing(from)
    editor().commands.setTextSelection(4)
    editor().view.focus()
    editor().commands.insertContent('ab')
    const built = editor()

    if (to === DRAFT) {
      store(draft('<p>Helablo there</p>'))
    }
    else {
      useCwa().resourcesManager.removeResource({ resource: DRAFT } as never)
      store(live('<p>Helablo there</p>', 2))
    }
    await nextTick()
    await moveTo(to)
    await wait(20)
    editor().commands.insertContent('c')

    expect([editor() === built, fake.builds.length, fake.joins.map(join => [join.name, join.ended]), editor().state.selection.from, editor().view.hasFocus()]).toEqual([true, 1, [[TEXT, false]], 7, true])
    expect(sessions.text(TEXT)).toBe('Helabclo there')
  })

  test('a window on the published version and one on its draft join the same text', async () => {
    store(live())
    store(draft())
    const onLive = await editing(LIVE)
    const onDraft = await editing(DRAFT)

    onDraft.editor().commands.insertContentAt(1, 'Oh ')

    await vi.waitFor(() => expect(onLive.editor().getText()).toBe('Oh Hello there'))
    expect([onLive.fake.deps.name(), onDraft.fake.deps.name()]).toEqual([TEXT, TEXT])
  })

  test('turning on the live version beside a draft leaves the text and edits alone, and turning it off joins again fresh', async () => {
    store(live('<p>Live</p>'))
    store(draft('<p>Drafted</p>'))
    const { editor, fake } = await editing(LIVE, '<p>Drafted</p>')
    const force = useCwa().admin.resourceStackManager.forcePublishedVersion

    force.value = true
    await vi.waitFor(() => expect(isShared(editor())).toBe(false))
    editor().commands.insertContentAt(5, '!')
    const alone = [fake.joins[0]!.endedBy, editor().isEditable, editor().getHTML(), writes.at(-1), sessions.open()]
    force.value = false
    await vi.waitFor(() => expect([isShared(editor()), editor().isEditable]).toEqual([true, true]))

    expect(alone).toEqual(['alone', true, '<p>Live!</p>', [LIVE, '<p>Live!</p>'], []])
    expect([fake.joins.length, fake.builds.at(-1)!.join, editor().getText()]).toEqual([2, fake.joins[1], 'Drafted'])
  })

  test('the live version shown with no draft is co-edited, Edit live or not', async () => {
    store(live())
    const { editor } = await editing(LIVE)

    useCwa().admin.resourceStackManager.forcePublishedVersion.value = true
    await wait(20)

    expect([isShared(editor()), sessions.open()]).toEqual([true, [TEXT]])
  })

  test('the first save into the live version shown with Edit live on, storing its draft and turning Edit live off at once, never takes the field off the text', async () => {
    store(live())
    const { editor, fake } = await editing(LIVE)
    const built = editor()
    const force = useCwa().admin.resourceStackManager.forcePublishedVersion
    force.value = true
    await wait(20)

    store(draft())
    force.value = false
    await wait(20)

    expect([editor() === built, fake.builds.length, fake.joins.map(join => join.ended), sessions.open()]).toEqual([true, 1, [false], [TEXT]])
  })
})

describe('CwaTipTapEditor: the page\'s stored HTML', () => {
  const refreshes = (fake: ReturnType<typeof sessions.last>) => fake.current()!.sent.filter(payload => decodeMessage('fromWindow', payload)?.type === 'refresh').length

  test('a save the session reports reaches the page\'s resource, where a table of contents reads it, and the editor stays', async () => {
    store(live())
    const { editor, fake } = await editing(LIVE)
    const built = editor()

    fake.deps.saver().saved(live('<p>Hello there, saved</p>', 2) as never)
    await nextTick()

    expect([useCwa().resources.getResource(LIVE).value?.data?.html, editor() === built]).toEqual(['<p>Hello there, saved</p>', true])
  })

  test('the page storing new HTML for the text asks its server to read it again, and so does the page moving to another version', async () => {
    store(live())
    store(draft())
    const { fake, moveTo } = await editing(DRAFT)

    store(draft('<p>Restored</p>', 2))
    await wait(10)
    const stored = refreshes(fake)
    await moveTo(LIVE)
    await wait(10)

    expect([stored, refreshes(fake)]).toEqual([1, 2])
  })
})

describe('CwaTipTapEditor editing alone while an Add runs', () => {
  test('stays typeable through the module\'s Add, its typing is carried into the model, and it still shows what another admin saved', async () => {
    const $cwa = useCwa()
    store({ ...live(), '@id': NEW_RESOURCE_IRI })
    const html = ref('<p>Hello</p>')
    const wrapper = mount(CwaTipTapEditor, { props: { model: { ...model(() => NEW_RESOURCE_IRI), model: computed({ get: () => html.value, set: value => writes.push([NEW_RESOURCE_IRI, value]) }) } as never, iri: NEW_RESOURCE_IRI, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    const editor = () => editorOf(wrapper) as Editor
    await vi.waitFor(() => expect(editor()?.isEditable).toBe(true))
    let added!: () => void
    const adding = $cwa.events.run({ name: 'add', iri: NEW_RESOURCE_IRI, targetIri: NEW_RESOURCE_IRI }, () => new Promise<void>(resolve => added = resolve))
    await vi.waitFor(() => expect(added).toBeDefined())

    editor().commands.insertContentAt(6, ' typed')
    const typed = [readOnly(editor()), writes.at(-1)]
    html.value = '<p>Saved elsewhere</p>'
    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Saved elsewhere</p>'))
    added()
    await adding

    expect([typed, readOnly(editor()), wrapper.find('.cwa-tiptap-held').exists(), sessions.open()]).toEqual([[false, [NEW_RESOURCE_IRI, '<p>Hello typed</p>']], false, false, []])
  })
})
