// @vitest-environment nuxt
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, nextTick, ref } from 'vue'
import type { Editor } from '@tiptap/core'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCwa } from '#imports'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { sharedTextName } from '../co-editing/shared-text'
import { fakeCollaboration as server } from '../../../test/utils/fake-collaboration'
import { OUTSIDE } from '../co-editing/replaced'
import type { ConflictSaver } from '../co-editing/replaced'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('../co-editing/socket', async () => {
  const { fakeCollaboration } = await import('../../../test/utils/fake-collaboration')
  return { holdSharedText: (name: string) => fakeCollaboration.holdSharedText(name), closeTabSocket: () => fakeCollaboration.closeTab() }
})
const savers = vi.hoisted(() => [] as { conflict: MockInstance<ConflictSaver['conflict']>, resolved: MockInstance, pending: MockInstance }[])
mockNuxtImport('useCwaFieldSaver', original => (...args: Parameters<typeof original>) => {
  const saver = original(...args)
  savers.push({ conflict: vi.spyOn(saver, 'conflict'), resolved: vi.spyOn(saver, 'resolved'), pending: vi.spyOn(saver, 'pending') })
  return saver
})
mockNuxtImport('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => true, on: () => () => {} }))

const LIVE = '/component/html_contents/saving-live'
const DRAFT = '/component/html_contents/saving-draft'
const mounted: VueWrapper[] = []

const live = (html = '<p>Hello</p>') => ({ '@id': LIVE, '@type': 'HtmlContent', html, '_metadata': { persisted: true, version: 1, publishable: { published: true } } })
const draft = (version: number, html: string) => ({ '@id': DRAFT, '@type': 'HtmlContent', html, 'publishedResource': LIVE, '_metadata': { persisted: true, version, publishable: { published: false } } })

const writes: [string, string | null | undefined][] = []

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

function editorOf(on: VueWrapper): Editor | undefined {
  return (on.vm as unknown as { editor?: Editor }).editor
}

function savingAnywhere() {
  const $cwa = useCwa()
  return [LIVE, DRAFT].map(iri => $cwa.resources.getResource(iri).value?.fieldStates?.html?.status)
}

afterEach(() => {
  writes.length = 0
  savers.length = 0
  useCwa().admin.resourceStackManager.forcePublishedVersion.value = undefined
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  server.reset()
  document.body.innerHTML = ''
})

describe('CwaTipTapEditor with @cwa/nuxt\'s own saver, field states and resources', () => {
  test('the first window on a published text shows each save as saved, also after its first save made the draft and the page moved to it', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    const iri = ref(LIVE)
    server.seeds[sharedTextName(LIVE, 'html')] = '<p>Hello</p>'
    server.inTab('me')
    const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => iri.value) as never, iri: iri.value, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(editorOf(wrapper)?.extensionManager.extensions.some(extension => extension.name === 'collaboration')).toBe(true), { timeout: 4000 })
    const told = (message: object) => server.providers(sharedTextName(LIVE, 'html')).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) }))
    const editor = () => editorOf(wrapper)!

    editor().commands.insertContentAt(6, ' a')
    told({ saving: true })
    told({ saved: draft(1, '<p>Hello a</p>') })
    await nextTick()
    iri.value = DRAFT
    await wrapper.setProps({ iri: DRAFT })
    await nextTick()
    const afterFirst = savingAnywhere()
    for (let save = 2; save < 5; save++) {
      editor().commands.insertContentAt(end(editor()), ` s${save}`)
      await nextTick()
      told({ saving: true })
      told({ saved: draft(save, `<p>Hello a s${save}</p>`) })
      await nextTick()
    }
    await new Promise(resolve => setTimeout(resolve, 50))

    expect([afterFirst.includes('saving'), savingAnywhere().includes('saving'), savingAnywhere()[1]]).toEqual([false, false, 'saved'])
  })
})

describe('CwaTipTapEditor as its resource moves between a draft and the published version', () => {
  async function mountOn(at: string, tab = 'me') {
    const iri = ref(at)
    server.seeds[sharedTextName(LIVE, 'html')] ??= '<p>Hello</p>'
    server.inTab(tab)
    const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => iri.value) as never, iri: at, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(editorOf(wrapper)?.extensionManager.extensions.some(extension => extension.name === 'collaboration')).toBe(true), { timeout: 4000 })
    const told = (message: object) => server.providers(sharedTextName(LIVE, 'html')).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) }))
    const moveTo = async (next: string) => {
      iri.value = next
      await wrapper.setProps({ iri: next })
      await nextTick()
    }
    return { wrapper, told, moveTo, editor: () => editorOf(wrapper)! }
  }

  test('the first window shows its saves as saved when the draft its first save made arrives over Mercure before the server says it saved', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    const { told, moveTo, editor } = await mountOn(LIVE)
    const first = editor()

    editor().commands.insertContentAt(6, ' a')
    told({ saving: true })
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Hello a</p>') as never })
    await nextTick()
    told({ saved: draft(1, '<p>Hello a</p>') })
    await moveTo(DRAFT)
    for (let save = 2; save < 4; save++) {
      editor().commands.insertContentAt(end(editor()), ` s${save}`)
      await nextTick()
      told({ saving: true })
      told({ saved: draft(save, `<p>Hello a s${save}</p>`) })
      await nextTick()
    }

    expect([savingAnywhere(), editor() === first]).toEqual([[undefined, 'saved'], true])
  })

  test('a window on the draft keeps its editor, focus and typing when Publish elsewhere deletes the draft and the page moves to the published version', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello</p>') as never })
    const { moveTo, editor } = await mountOn(DRAFT)
    const first = editor()
    editor().commands.focus('end')
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))

    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await nextTick()
    await moveTo(LIVE)
    editor().commands.insertContent(' typed')

    expect([editor() === first, editor().isFocused, editor().getText()]).toEqual([true, true, 'Hello typed'])
  })
})

describe('CwaTipTapEditor when an admin chose to edit the published version beside a draft', () => {
  test('shows and edits the published version on its own, while the draft keeps its shared text, also after this window saved into the draft', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live('<p>Published</p>') as never })
    server.seeds[sharedTextName(LIVE, 'html')] = '<p>Published</p>'
    const a = await mountShared(LIVE, 'a')
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Draft</p>') as never })
    a.told({ saved: draft(1, '<p>Draft</p>') })
    const b = await mountShared(DRAFT, 'b')

    $cwa.admin.resourceStackManager.forcePublishedVersion.value = true
    await nextTick()
    await vi.waitFor(() => expect(isShared(a.editor())).toBe(false))
    a.editor().commands.insertContentAt(10, ' typed')
    await new Promise(resolve => setTimeout(resolve, 50))

    expect([a.editor().getHTML(), writes.at(-1), isShared(b.editor()), b.editor().getText().includes('typed')]).toEqual(['<p>Published typed</p>', [LIVE, '<p>Published typed</p>'], true, false])
  })
})

describe('CwaTipTapEditor on a published text with no draft, after a Publish left the published version chosen', () => {
  test.each([
    ['as @cwa/nuxt alpha.80 leaves the choice', false],
    ['when the save\'s answer resets the choice', true],
  ])('keeps its shared text and every word while its save makes a draft that arrives over Mercure before the save is answered (%s)', async (_, reset) => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[sharedTextName(LIVE, 'html')] = '<p>Hello</p>'
    $cwa.admin.resourceStackManager.forcePublishedVersion.value = true
    const a = await mountShared(LIVE, 'a')
    const first = a.editor()
    const shared: boolean[] = []

    a.editor().commands.insertContentAt(6, ' a')
    a.told({ saving: true })
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Hello a</p>') as never })
    await nextTick()
    shared.push(isShared(a.editor()))
    a.editor().commands.insertContentAt(end(a.editor()), ' b')
    a.told({ saved: draft(1, '<p>Hello a</p>') })
    reset && ($cwa.admin.resourceStackManager.forcePublishedVersion.value = undefined)
    await nextTick()
    shared.push(isShared(a.editor()))
    await a.moveTo(DRAFT)
    await new Promise(resolve => setTimeout(resolve, 50))

    expect([shared, isShared(a.editor()), a.editor() === first, a.editor().getText()]).toEqual([[true, true], true, true, 'Hello a b'])
  })

  test('still edits the published version on its own when the admin chooses it once the draft is there, while the draft is saved again, and shares the text once the draft is gone', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[sharedTextName(LIVE, 'html')] = '<p>Hello</p>'
    $cwa.admin.resourceStackManager.forcePublishedVersion.value = true
    const a = await mountShared(LIVE, 'a')
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Hello</p>') as never })
    a.told({ saved: draft(1, '<p>Hello</p>') })
    $cwa.admin.resourceStackManager.forcePublishedVersion.value = undefined
    await nextTick()

    $cwa.admin.resourceStackManager.forcePublishedVersion.value = true
    await nextTick()
    await vi.waitFor(() => expect(isShared(a.editor())).toBe(false))
    $cwa.resourcesManager.storeResource({ resource: draft(2, '<p>Hello again</p>') as never })
    await nextTick()
    const savedAgain = isShared(a.editor())
    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await nextTick()

    await vi.waitFor(() => expect([savedAgain, isShared(a.editor())]).toEqual([false, true]))
  })
})

async function mountShared(at: string, tab: string) {
  const iri = ref(at)
  server.inTab(tab)
  const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => iri.value) as never, iri: at, field: 'html' }, attachTo: document.body })
  mounted.push(wrapper)
  await vi.waitFor(() => expect(editorOf(wrapper) && isShared(editorOf(wrapper)!)).toBe(true), { timeout: 4000 })
  return {
    editor: () => editorOf(wrapper)!,
    told: (message: object) => server.providers(sharedTextName(LIVE, 'html')).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) })),
    moveTo: async (next: string) => {
      iri.value = next
      await wrapper.setProps({ iri: next })
      await nextTick()
    },
  }
}

function isShared(editor: Editor) {
  return editor.extensionManager.extensions.some(extension => extension.name === 'collaboration')
}

function end(editor: Editor) {
  return editor.state.doc.content.size - 1
}

describe('CwaTipTapEditor when a change from outside replaced what was typed', () => {
  async function windows() {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[sharedTextName(LIVE, 'html')] = '<p>Hello</p>'
    const opened = []
    for (const tab of ['typing', 'reading']) {
      server.inTab(tab)
      const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => LIVE) as never, iri: LIVE, field: 'html' }, attachTo: document.body })
      mounted.push(wrapper)
      await vi.waitFor(() => expect(editorOf(wrapper)?.extensionManager.extensions.some(extension => extension.name === 'collaboration')).toBe(true), { timeout: 4000 })
      opened.push({ wrapper, saver: savers.at(-1)!, provider: server.providers(sharedTextName(LIVE, 'html')).at(-1)! })
    }
    const [typing, reading] = opened as [typeof opened[0], typeof opened[0]]
    const replace = (replaced: object) => server.serverDoc(sharedTextName(LIVE, 'html')).getMap(OUTSIDE).set('replaced', { id: 'l 2', html: '<p>Hello typed</p>', theirs: 'Restored', asked: [typing.provider.document.clientID], ...replaced })
    return { typing, reading, replace }
  }

  test('only the window that typed is asked, with the module\'s own prompt beside the text, and keeping theirs there reaches the site\'s server', async () => {
    const { typing, reading, replace } = await windows()

    replace({})
    await vi.waitFor(() => expect(typing.wrapper.find('[data-testid="remote-change-keep"]').exists()).toBe(true))
    await typing.wrapper.find('[data-testid="remote-change-keep"]').trigger('click')

    expect([reading.saver.conflict.mock.calls.length, reading.wrapper.find('[data-testid="remote-change"]').exists(), typing.provider.stateless.at(-1), typing.saver.conflict.mock.lastCall![0].value]).toEqual([0, false, JSON.stringify({ keep: 'l 2' }), 'Restored'])
  })

  test('a window asked still tells its saver it typed, so the saver can save that once it is answered, and stops being asked once someone else kept theirs', async () => {
    const { typing, replace } = await windows()
    replace({})
    await vi.waitFor(() => expect(typing.saver.conflict).toHaveBeenCalledTimes(1))

    editorOf(typing.wrapper)!.commands.insertContentAt(6, ' more')
    replace({ kept: true })

    await vi.waitFor(() => expect(typing.saver.resolved).toHaveBeenCalledTimes(1))
    expect(typing.saver.pending).toHaveBeenCalled()
  })
})
