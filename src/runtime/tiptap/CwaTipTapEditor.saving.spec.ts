import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, ref, toValue } from 'vue'
import type { Editor } from '@tiptap/core'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaRealtime, useCwaFieldSaver } from '#imports'
import { useCwa } from '#imports'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import CwaHtmlField from '../html-field/CwaHtmlField.vue'
import { sharedTextName } from '../co-editing/shared-text'
import { answerFlush, fakeCollaboration as server } from '../../../test/utils/fake-collaboration'
import type { FakeProvider } from '../../../test/utils/fake-collaboration'
import { FLUSH_MS } from '../co-editing/server-saves'
import { ledgerOf, outsideOf, setLedger } from '../server/text/records'
import { mineOf, setMine } from '../server/text/server-state'
import type { Hold } from '../server/text/server-state'
import { createTexts } from '../server/text/text'
import type { ConflictSaver } from '../co-editing/replaced'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
const storedAt = (name: string, iri: string, version: number, html: string) => setLedger(server.serverRecords(name), { ...ledgerOf(server.serverRecords(name)), at: { iri, version, html } }, 'test')
const holds = (name: string) => {
  const states = server.serverStates(name)
  return {
    set: (key: string, hold: Hold) => setMine(states, { holds: { ...mineOf(states).holds, [key]: hold } }),
    delete: (key: string) => setMine(states, { holds: Object.fromEntries(Object.entries(mineOf(states).holds).filter(([held]) => held !== key)) }),
  }
}

vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/fake-collaboration')).fakeCollaboration.hocuspocus)
vi.mock('../co-editing/socket', async importOriginal => (await import('../../../test/utils/fake-collaboration')).fakeCollaboration.tabbed(await importOriginal<typeof import('../co-editing/socket')>()))
const savers = vi.hoisted(() => [] as { target: () => unknown, conflict: MockInstance<ConflictSaver['conflict']>, resolved: MockInstance, pending: MockInstance, failed: MockInstance, saved: MockInstance, flush: () => Promise<unknown> }[])
const alpha89 = vi.hoisted(() => ({ busy: undefined as undefined | { value: false | string }, on: '' }))
mockNuxtImport<typeof useCwaFieldSaver>('useCwaFieldSaver', original => (...args: Parameters<typeof original>) => {
  const saver = alpha89.busy ? Object.assign(original(...args), { busy: busyOn(() => toValue(args[0])) }) : original(...args)
  savers.push({ target: () => (args[0] as { value?: unknown }).value, conflict: vi.spyOn(saver, 'conflict'), resolved: vi.spyOn(saver, 'resolved'), pending: vi.spyOn(saver, 'pending'), failed: vi.spyOn(saver, 'failed'), saved: vi.spyOn(saver, 'saved'), flush: args[2].flush })
  return saver
})
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => true, on: () => () => {} }))

const LIVE = '/component/html_contents/saving-live'
const DRAFT = '/component/html_contents/saving-draft'
const NEW = '__new__'
const mounted: VueWrapper[] = []

const live = (html = '<p>Hello</p>') => ({ '@id': LIVE, '@type': 'HtmlContent', html, '_metadata': { persisted: true, version: 1, publishable: { published: true } } })
const draft = (version: number, html: string) => ({ '@id': DRAFT, '@type': 'HtmlContent', html, 'publishedResource': LIVE, '_metadata': { persisted: true, version, publishable: { published: false } } })

const writes: [string, string | null | undefined][] = []

function busyOn(iri: () => unknown) {
  const held = alpha89.busy
  const component = (at: unknown) => typeof at === 'string' ? useCwa().resources.findPublishedComponentIri(at).value ?? at : at
  return computed(() => !!held && iri() !== undefined && component(iri()) === component(alpha89.on || LIVE) && held.value)
}

function model(iri: () => string) {
  const $cwa = useCwa()
  return {
    ...alpha89.busy && { busy: busyOn(iri) },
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
  vi.useRealTimers()
  alpha89.busy = undefined
  alpha89.on = ''
  writes.length = 0
  savers.length = 0
  useCwa().admin.resourceStackManager.forcePublishedVersion.value = undefined
  ;[DRAFT, NEW].forEach(iri => useCwa().resourcesManager.removeResource({ resource: iri } as never))
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  server.reset()
  document.body.innerHTML = ''
})

const LIVE_TEXT = sharedTextName(LIVE, 'html')
const DRAFT_TEXT = sharedTextName(DRAFT, 'html')
const toldOn = (name: string, message: object) => server.providers(name).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) }))

function handedOff(version: number, html: string) {
  toldOn(LIVE_TEXT, { saved: draft(version, html) })
  server.moveText(LIVE_TEXT, DRAFT_TEXT)
  storedAt(DRAFT_TEXT, DRAFT, version, html)
}

describe('CwaTipTapEditor with @cwa/nuxt\'s own saver, field states and resources', () => {
  test('the first window on a published text shows each save as saved, also after its first save made the draft and the page moved to it', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { editor, moveTo } = await mountShared(LIVE, 'me')

    editor().commands.insertContentAt(6, ' a')
    toldOn(LIVE_TEXT, { saving: true })
    handedOff(1, '<p>Hello a</p>')
    await moveTo(DRAFT)
    await vi.waitFor(() => expect(server.providers(DRAFT_TEXT).some(provider => provider.synced) && isShared(editor())).toBe(true))
    const afterFirst = savingAnywhere()
    for (let save = 2; save < 5; save++) {
      editor().commands.insertContentAt(end(editor()), ` s${save}`)
      await nextTick()
      toldOn(DRAFT_TEXT, { saving: true })
      toldOn(DRAFT_TEXT, { saved: draft(save, `<p>Hello a s${save}</p>`) })
      await nextTick()
    }
    await new Promise(resolve => setTimeout(resolve, 50))

    expect([afterFirst.includes('saving'), savingAnywhere().includes('saving'), savingAnywhere()[1], editor().getText(), server.open()]).toEqual([false, false, 'saved', 'Hello a s2 s3 s4', [DRAFT_TEXT]])
  })
})

describe('CwaTipTapEditor as its resource moves between a draft and the published version', () => {
  test('the first window shows its saves as saved, and keeps every word, when the draft its first save made arrives over Mercure before the server says it saved', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(LIVE, 'me')

    editor().commands.insertContentAt(6, ' a')
    toldOn(LIVE_TEXT, { saving: true })
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Hello a</p>') as never })
    await nextTick()
    editor().commands.insertContentAt(end(editor()), ' b')
    await nextTick()
    handedOff(1, '<p>Hello a</p>')
    await moveTo(DRAFT)
    await vi.waitFor(() => expect(server.providers(DRAFT_TEXT).some(provider => provider.synced) && isShared(editor())).toBe(true))
    for (let save = 2; save < 4; save++) {
      editor().commands.insertContentAt(end(editor()), ` s${save}`)
      await nextTick()
      toldOn(DRAFT_TEXT, { saving: true })
      toldOn(DRAFT_TEXT, { saved: draft(save, `<p>Hello a b s${save}</p>`) })
      await nextTick()
    }

    expect([savingAnywhere(), editor().getText(), server.serverText(DRAFT_TEXT)?.includes('Hello a b s2 s3')]).toEqual([[undefined, 'saved'], 'Hello a b s2 s3', true])
  })

  test('a window whose page moves to the draft before the server says its text moved goes on to the draft\'s text with its own document, so its typing since is kept', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(LIVE, 'me')
    editor().commands.insertContentAt(6, ' a')
    server.startFrom(LIVE_TEXT, DRAFT_TEXT)
    const window = server.providers(LIVE_TEXT)[0]!.document
    editor().commands.insertContentAt(end(editor()), ' b')
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Hello a</p>') as never })

    await moveTo(DRAFT)
    await vi.waitFor(() => expect(server.providers(DRAFT_TEXT).some(provider => provider.synced) && isShared(editor())).toBe(true))

    expect([server.providers(DRAFT_TEXT)[0]!.document === window, editor().getText(), server.serverText(DRAFT_TEXT)?.includes('Hello a b')]).toEqual([true, 'Hello a b', true])
  })

  test('a window whose page moves from a deleted draft to the published version takes no typing in the draft\'s editor until it is built on the published version\'s text', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello draft</p>') as never })
    server.seeds[DRAFT_TEXT] = '<p>Hello draft</p>'
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(DRAFT, 'me')
    server.latency.ms = 100

    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await moveTo(LIVE)
    type(editor(), ' typed')
    const meanwhile = [locked(editor()), editor().getText()]
    await vi.waitFor(() => expect(editor().getText()).toBe('Hello'))

    expect([meanwhile, isShared(editor()), locked(editor())]).toEqual([[true, 'Hello draft'], true, false])
  })

  test('a window that clicks into its text while its page moves to the published version keeps the focus in the editor built there', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello</p>') as never })
    server.seeds[DRAFT_TEXT] = '<p>Hello</p>'
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(DRAFT, 'me')
    const before = editor()
    server.latency.ms = 100

    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await moveTo(LIVE)
    before.commands.focus('end')
    await vi.waitFor(() => expect(editor() !== before && server.providers(LIVE_TEXT).some(provider => provider.synced) && isShared(editor())).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(editor().view.hasFocus()).toBe(true)
  })

  test('a window on the draft whose text ended elsewhere is read-only until the page moves to the published version, then edits its text with the focus and caret kept', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello</p>') as never })
    server.seeds[DRAFT_TEXT] = '<p>Hello</p>'
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(DRAFT, 'me')
    editor().commands.focus('end')
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))

    server.endText(DRAFT_TEXT)
    await nextTick()
    const whileEnded = locked(editor())
    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await moveTo(LIVE)
    await vi.waitFor(() => expect(server.providers(LIVE_TEXT).some(provider => provider.synced) && isShared(editor()) && !locked(editor())).toBe(true))
    editor().commands.insertContent(' typed')

    expect([whileEnded, editor().view.hasFocus(), editor().getText(), server.serverText(LIVE_TEXT)?.includes('Hello typed')]).toEqual([true, true, 'Hello typed', true])
  })
})

describe('CwaTipTapEditor when an admin chose to edit the published version beside a draft', () => {
  test('edits the published version in a shared text of its own, which the draft\'s windows never see', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live('<p>Published</p>') as never })
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Draft</p>') as never })
    server.seeds[LIVE_TEXT] = '<p>Published</p>'
    server.seeds[DRAFT_TEXT] = '<p>Draft</p>'
    const a = await mountShared(LIVE, 'a')
    const b = await mountShared(DRAFT, 'b')

    a.editor().commands.insertContentAt(10, ' typed')
    await new Promise(resolve => setTimeout(resolve, 50))

    expect([a.editor().getHTML(), b.editor().getHTML(), server.serverText(LIVE_TEXT)?.includes('typed'), writes]).toEqual(['<p>Published typed</p>', '<p>Draft</p>', true, []])
  })
})

async function mountShared(at: string, tab: string) {
  const iri = ref(at)
  server.inTab(tab)
  const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => iri.value) as never, iri: at, field: 'html' }, attachTo: document.body })
  mounted.push(wrapper)
  await vi.waitFor(() => expect(editorOf(wrapper) && isShared(editorOf(wrapper)!)).toBe(true), { timeout: 4000 })
  return {
    wrapper,
    editor: () => editorOf(wrapper)!,
    told: (message: object) => server.providers(sharedTextName(LIVE, 'html')).forEach(provider => provider.emit('stateless', { payload: JSON.stringify(message) })),
    moveTo: async (next: string) => {
      iri.value = next
      await wrapper.setProps({ iri: next })
      await nextTick()
    },
  }
}

const locked = (editor: Editor) => editor.view.dom.getAttribute('aria-readonly') === 'true'
const type = (editor: Editor, text: string) => editor.view.dispatch(editor.state.tr.insertText(text))
const press = (editor: Editor, key: string) => editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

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
    const replace = (replaced: object) => outsideOf(server.serverRecords(sharedTextName(LIVE, 'html'))).set('replaced', { id: 'l 2', html: '<p>Hello typed</p>', theirs: 'Restored', asked: [typing.provider.document.clientID], ...replaced })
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

describe('CwaTipTapEditor when its field goes read-only or away while the site\'s server saves it', () => {
  const NAME = sharedTextName(LIVE, 'html')

  async function savingOnLive() {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    server.answer.stateless = () => {}
    server.inTab('me')
    const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => LIVE) as never, iri: LIVE, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(editorOf(wrapper) && isShared(editorOf(wrapper)!)).toBe(true), { timeout: 4000 })
    const provider = server.providers(NAME).at(-1)!
    const told = (message: object) => provider.emit('stateless', { payload: JSON.stringify(message) })
    const answered = (message: object) => {
      told(message)
      provider.stateless.forEach(payload => answerFlush(provider, payload, message))
    }
    editorOf(wrapper)!.commands.insertContentAt(6, '!')
    await nextTick()
    told({ saving: true })
    return { $cwa, wrapper, told, answered }
  }

  test('deselected but mounted, Retry answers with the stored draft and still tells the saver it saved', async () => {
    const { wrapper, told } = await savingOnLive()
    await wrapper.setProps({ disabled: true })
    await nextTick()
    told({ failed: 500 })
    await nextTick()
    const saver = savers.at(-1)!

    const retried = (saver.failed.mock.lastCall![1] as () => Promise<unknown>)()
    await vi.waitFor(() => expect(server.providers(NAME).at(-1)?.stateless).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)]))
    const reopened = server.providers(NAME).at(-1)!
    answerFlush(reopened, reopened.stateless[0]!, { saved: draft(1, '<p>Hello!</p>') })

    expect([((await retried) as { '@id'?: string })['@id'], saver.saved.mock.lastCall?.[0]?.['@id'], savingAnywhere().includes('error')]).toEqual([DRAFT, DRAFT, false])
  })

  test('selected, Retry asks the server over the open text and answers with its save', async () => {
    const { told } = await savingOnLive()
    told({ failed: 500 })
    await nextTick()
    const saver = savers.at(-1)!
    const provider = server.providers(NAME).at(-1)!

    const retried = (saver.failed.mock.lastCall![1] as () => Promise<unknown>)()
    answerFlush(provider, provider.stateless.at(-1)!, { saved: draft(1, '<p>Hello!</p>') })

    expect([((await retried) as { '@id'?: string })['@id'], server.open()]).toEqual([DRAFT, [NAME]])
  })

  describe('unmounted with its failure shown, Retry from the module\'s toast', () => {
    async function failedThenUnmounted() {
      const world = await savingOnLive()
      world.wrapper.unmount()
      await nextTick()
      world.told({ failed: 503 })
      await nextTick()
      const saver = savers.at(-1)!
      return { ...world, saver, retry: () => (saver.failed.mock.lastCall![1] as () => Promise<unknown>)() }
    }
    let reopened: FakeProvider | undefined
    const flushes = () => reopened!.stateless.filter(payload => payload.startsWith('{"flush"'))
    const asked = () => vi.waitFor(() => {
      reopened = server.providers(NAME).at(-1)
      expect(flushes().length).toBeGreaterThan(0)
    })

    test('once the API is back, asks the server to save, stores the draft its answer made, tells the saver it saved and closes the text', async () => {
      const { $cwa, saver, retry } = await failedThenUnmounted()
      const openAfterFailing = server.open()

      const retried = retry()
      await asked()
      answerFlush(reopened!, flushes()[0]!, { saved: draft(1, '<p>Hello!</p>') })
      const answer = await retried

      expect([openAfterFailing, flushes().length, $cwa.resources.getResource(DRAFT).value?.data?.html, (answer as { '@id'?: string })['@id'], saver.saved.mock.lastCall?.[0]?.['@id'], server.open()]).toEqual([[], 1, '<p>Hello!</p>', DRAFT, DRAFT, []])
    })

    test('while the API is still down, fails again with a Retry that still works, and closes the text each time', async () => {
      const { saver, retry } = await failedThenUnmounted()
      const first = retry()
      await asked()
      reopened!.emit('stateless', { payload: JSON.stringify({ failed: 503 }) })
      answerFlush(reopened!, flushes()[0]!, { failed: 503 })
      const afterFailing = [await first, saver.failed.mock.calls.length, server.open()]

      const second = (saver.failed.mock.lastCall![1] as () => Promise<unknown>)()
      await asked()
      answerFlush(reopened!, flushes()[0]!, { saved: draft(1, '<p>Hello!</p>') })

      expect([afterFailing, ((await second) as { '@id'?: string })['@id'], server.open()]).toEqual([[false, 2, []], DRAFT, []])
    })

    test('that never reaches the server within 10 seconds answers false and closes the text', async () => {
      const { retry } = await failedThenUnmounted()
      server.latency.ms = 60_000
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const retried = retry()
      vi.advanceTimersByTime(FLUSH_MS)

      expect([await retried, server.open()]).toEqual([false, []])
    })

    test('with no answer within 10 seconds, fails again and closes the text', async () => {
      const { saver, retry } = await failedThenUnmounted()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const retried = retry()
      await asked()
      vi.advanceTimersByTime(FLUSH_MS)

      expect([await retried, saver.failed.mock.calls.length, typeof saver.failed.mock.lastCall![1], server.open()]).toEqual([false, 2, 'function', []])
    })

    test('a second Retry while one runs joins it: one ask, answered once', async () => {
      const { saver, retry } = await failedThenUnmounted()
      const first = retry()
      const second = retry()
      await asked()
      answerFlush(reopened!, flushes()[0]!, { saved: draft(1, '<p>Hello!</p>') })
      const answers = await Promise.all([first, second])

      expect([flushes().length, saver.saved.mock.calls.length, answers.map(answer => (answer as { '@id'?: string })['@id']), server.open()]).toEqual([1, 1, [DRAFT, DRAFT], []])
    })

    test('with the editor mounted again while it runs, one ask, answered once, and the editor keeps the text', async () => {
      const { saver, retry } = await failedThenUnmounted()
      const retried = retry()
      await asked()
      const again = mount(CwaTipTapEditor, { props: { model: model(() => LIVE) as never, iri: LIVE, field: 'html' }, attachTo: document.body })
      mounted.push(again)
      await vi.waitFor(() => expect(editorOf(again) && isShared(editorOf(again)!)).toBe(true), { timeout: 4000 })
      answerFlush(reopened!, flushes()[0]!, { saved: draft(1, '<p>Hello!</p>') })
      const answer = await retried

      expect([server.providers(NAME).length, flushes().length, saver.saved.mock.calls.length, (answer as { '@id'?: string })['@id'], server.open()]).toEqual([1, 1, 1, DRAFT, [NAME]])
    })
  })

  test.each([
    ['deselected', (wrapper: VueWrapper) => wrapper.setProps({ disabled: true })],
    ['unmounted', (wrapper: VueWrapper) => wrapper.unmount()],
  ])('when %s, a Publish waiting for the save gets the draft it made, and the text is let go only once the server answers', async (_, leave) => {
    const { $cwa, wrapper, answered } = await savingOnLive()
    const published = $cwa.resourcesManager.flushPendingUpdates()

    await leave(wrapper)
    await nextTick()
    const openBefore = server.open()
    answered({ saved: draft(1, '<p>Hello!</p>') })
    await published
    await nextTick()

    expect([openBefore, server.open(), $cwa.resources.getResource(DRAFT).value?.data?.html]).toEqual([[NAME], [], '<p>Hello!</p>'])
  })

  test('unmounted, with no editor mounted when the server answers, the draft its save made is still stored in the page', async () => {
    const { $cwa, wrapper, told } = await savingOnLive()

    wrapper.unmount()
    told({ saved: draft(1, '<p>Hello!</p>') })
    await nextTick()

    expect([$cwa.resources.getResource(DRAFT).value?.data?.html, $cwa.resources.findDraftComponentIri(LIVE).value, server.open()]).toEqual(['<p>Hello!</p>', DRAFT, []])
  })

  test.each([
    ['a late answer never replaces the newer version the page already holds', 3, '<p>Newer</p>'],
    ['a newer answer replaces the older version the page holds', 1, '<p>Hello!</p>'],
  ])('%s', async (_, held, kept) => {
    const { $cwa, told } = await savingOnLive()
    $cwa.resourcesManager.storeResource({ resource: draft(held, held > 2 ? '<p>Newer</p>' : '<p>Older</p>') as never })
    await nextTick()

    told({ saved: draft(2, '<p>Hello!</p>') })
    await nextTick()

    expect($cwa.resources.getResource(DRAFT).value?.data?.html).toBe(kept)
  })

  test('an answer with the published copy that links its draft is stored, and the page still maps the published version to the draft', async () => {
    const { $cwa, told } = await savingOnLive()
    $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Hello!</p>') as never })
    await nextTick()

    told({ saved: { ...live('<p>Live again</p>'), draftResource: DRAFT, _metadata: { persisted: true, version: 2, publishable: { published: true } } } })
    await nextTick()

    expect([$cwa.resources.findDraftComponentIri(LIVE).value, $cwa.resources.getResource(LIVE).value?.data?.html]).toEqual([DRAFT, '<p>Live again</p>'])
  })

  test('deselected, the draft its save made is stored and the save bar is not left saving', async () => {
    const { $cwa, wrapper, told } = await savingOnLive()

    await wrapper.setProps({ disabled: true })
    await nextTick()
    told({ saved: draft(1, '<p>Hello!</p>') })
    await nextTick()

    expect([$cwa.resources.getResource(DRAFT).value?.data?.html, savingAnywhere().includes('saving'), server.open()]).toEqual(['<p>Hello!</p>', false, []])
  })

  test('deselected, a Publish clicked before the server answers waits for the draft its save made', async () => {
    const { $cwa, wrapper, answered } = await savingOnLive()
    let settled = false

    await wrapper.setProps({ disabled: true })
    await nextTick()
    const published = $cwa.resourcesManager.flushPendingUpdates().then(() => settled = true)
    await new Promise(resolve => setTimeout(resolve, 20))
    const settledBefore = settled
    answered({ saved: draft(1, '<p>Hello!</p>') })
    await published

    expect([settledBefore, settled, server.open()]).toEqual([false, true, []])
  })

  test('deselected and failed, Retry opens the text again, asks the server to save, and its answer stores the draft and clears the error', async () => {
    const { $cwa, wrapper, told } = await savingOnLive()
    await wrapper.setProps({ disabled: true })
    await nextTick()
    told({ failed: 500 })
    await nextTick()

    savers.at(-1)!.failed.mock.lastCall![1]()
    await vi.waitFor(() => expect(server.providers(NAME).at(-1)?.stateless).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)]))
    const opened = server.open()
    const reopened = server.providers(NAME).at(-1)!
    answerFlush(reopened, reopened.stateless[0]!, { saved: draft(1, '<p>Hello!</p>') })
    await nextTick()

    expect([opened, server.open(), $cwa.resources.getResource(DRAFT).value?.data?.html, savingAnywhere().includes('error')]).toEqual([[NAME], [], '<p>Hello!</p>', false])
  })

  test('deselected and failed, a Retry that fails again keeps the error and lets the text go, and Retry works again', async () => {
    const { wrapper, told } = await savingOnLive()
    await wrapper.setProps({ disabled: true })
    await nextTick()
    told({ failed: 500 })
    await nextTick()

    const first = savers.at(-1)!.failed.mock.lastCall![1]()
    await vi.waitFor(() => expect(server.providers(NAME).at(-1)?.stateless).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)]))
    const reopened = server.providers(NAME).at(-1)!
    reopened.emit('stateless', { payload: JSON.stringify({ failed: 503 }) })
    answerFlush(reopened, reopened.stateless[0]!, { failed: 503 })
    await first
    const afterFailing = [server.open(), savingAnywhere()[0]]
    savers.at(-1)!.failed.mock.lastCall![1]()

    await vi.waitFor(() => expect(server.providers(NAME).at(-1)?.stateless).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)]))
    expect([afterFailing, server.open()]).toEqual([[[], 'error'], [NAME]])
  })

  test('deselected, a save the server never answers within 10 seconds is shown failed on the field, and Retry once the API is back saves it and clears the error', async () => {
    const { $cwa, wrapper } = await savingOnLive()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await wrapper.setProps({ disabled: true })
    await nextTick()
    vi.advanceTimersByTime(FLUSH_MS)
    await new Promise(resolve => setImmediate(resolve))
    const shown = [server.open(), savingAnywhere()[0], savers.at(-1)!.failed.mock.lastCall![0]]
    savers.at(-1)!.failed.mock.lastCall![1]()
    await vi.waitFor(() => expect(server.providers(NAME).at(-1)?.stateless).toEqual([expect.stringMatching(/^{"flush":"[^"]+"}$/)]))
    const reopened = server.providers(NAME).at(-1)!
    answerFlush(reopened, reopened.stateless[0]!, { saved: draft(1, '<p>Hello!</p>') })
    await nextTick()

    expect([shown, server.open(), $cwa.resources.getResource(DRAFT).value?.data?.html, savingAnywhere().includes('error')]).toEqual([[[], 'error', 'This text\'s save could not be confirmed.'], [], '<p>Hello!</p>', false])
  })

  test('deselected, a failed save is shown to the admin on the field, and the text is let go', async () => {
    const { wrapper, told } = await savingOnLive()

    await wrapper.setProps({ disabled: true })
    await nextTick()
    const openBefore = server.open()
    told({ failed: 500 })
    await nextTick()

    expect([openBefore, server.open(), savers.at(-1)!.failed.mock.calls.length, savingAnywhere()[0]]).toEqual([[NAME], [], 1, 'error'])
  })
})

describe('CwaHtmlField while the site\'s server saves a published text with no draft', () => {
  test.each([['', false], [', also when the draft arrives over Mercure first', true]])('the draft the first save made is stored and the editor kept, through the field in edit mode, after the server\'s updates to the shared text%s', async (_, mercure) => {
    const NAME = sharedTextName(LIVE, 'html')
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    server.answer.stateless = () => {}
    $cwa.admin.toggleEdit(true)
    const ignoreSignOut = vi.spyOn($cwa.admin, 'toggleEdit').mockImplementation(() => {})
    onTestFinished(() => {
      ignoreSignOut.mockRestore()
      $cwa.admin.toggleEdit(false)
      $cwa.admin.resourceStackManager.resetStack(true)
    })
    $cwa.admin.resourceStackManager.selectStack([{ iri: LIVE, domElements: ref([]), displayName: 'Text', clickTarget: document.body }] as never, 'page')
    const stored = vi.spyOn($cwa.resourcesManager, 'storeResource')
    const Position = defineComponent(() => () => {
      const current = $cwa.admin.resourceStackManager.currentIri.value
      const draftIri = $cwa.resources.findDraftComponentIri(LIVE).value
      const iri = current && [draftIri, LIVE].includes(current) ? current : draftIri || LIVE
      return h(CwaHtmlField, { iri })
    })
    const wrapper = mount(Position, { attachTo: document.body })
    mounted.push(wrapper)
    const editor = () => wrapper.findComponent(CwaTipTapEditor).vm as unknown as { editor?: Editor }
    await vi.waitFor(() => expect(editor()?.editor && isShared(editor().editor!)).toBe(true), { timeout: 4000 })
    const first = editor().editor
    const editable = first!.isEditable
    const provider = server.providers(NAME).at(-1)!
    const told = (message: object) => provider.emit('stateless', { payload: JSON.stringify(message) })

    editor().editor!.commands.insertContentAt(6, '!')
    await nextTick()
    told({ saving: true })
    await new Promise(resolve => setTimeout(resolve, 50))
    mercure && $cwa.resourcesManager.storeResource({ resource: draft(1, '<p>Hello!</p>') as never })
    await nextTick()
    storedAt(NAME, DRAFT, 1, '<p>Hello!</p>')
    told({ saved: draft(1, '<p>Hello!</p>') })
    await nextTick()
    told({ saved: draft(1, '<p>Hello!</p>') })
    await nextTick()

    expect([editable, stored.mock.calls.some(([{ resource }]) => resource['@id'] === DRAFT), $cwa.resources.getResource(DRAFT).value?.data?.html, editor() && editor().editor === first]).toEqual([true, true, '<p>Hello!</p>', true])
  })

  test('the draft is stored, and shown, when the field\'s component is unmounted between the server\'s updates and its answer, and mounted again after', async () => {
    const NAME = sharedTextName(LIVE, 'html')
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    server.answer.stateless = () => {}
    $cwa.admin.toggleEdit(true)
    const ignoreSignOut = vi.spyOn($cwa.admin, 'toggleEdit').mockImplementation(() => {})
    onTestFinished(() => {
      ignoreSignOut.mockRestore()
      $cwa.admin.toggleEdit(false)
      $cwa.admin.resourceStackManager.resetStack(true)
    })
    $cwa.admin.resourceStackManager.selectStack([{ iri: LIVE, domElements: ref([]), displayName: 'Text', clickTarget: document.body }] as never, 'page')
    const loading = ref(false)
    const Position = defineComponent(() => () => {
      const current = $cwa.admin.resourceStackManager.currentIri.value
      const draftIri = $cwa.resources.findDraftComponentIri(LIVE).value
      const iri = current && [draftIri, LIVE].includes(current) ? current : draftIri || LIVE
      return loading.value ? h('div', 'Loading') : h(CwaHtmlField, { iri })
    })
    const wrapper = mount(Position, { attachTo: document.body })
    mounted.push(wrapper)
    const editor = () => wrapper.findComponent(CwaTipTapEditor).vm as unknown as { editor?: Editor }
    await vi.waitFor(() => expect(editor()?.editor && isShared(editor().editor!)).toBe(true), { timeout: 4000 })
    const provider = server.providers(NAME).at(-1)!
    const told = (message: object) => provider.emit('stateless', { payload: JSON.stringify(message) })

    editor().editor!.commands.insertContentAt(6, '!')
    await nextTick()
    told({ saving: true })
    loading.value = true
    await nextTick()
    told({ saved: draft(1, '<p>Hello!</p>') })
    await nextTick()
    loading.value = false
    await vi.waitFor(() => expect(wrapper.findComponent(CwaTipTapEditor).exists() && editor().editor && isShared(editor().editor!)).toBe(true), { timeout: 4000 })

    expect([$cwa.resources.getResource(DRAFT).value?.data?.html, wrapper.findComponent(CwaTipTapEditor).props('iri')]).toEqual(['<p>Hello!</p>', DRAFT])
  })
})

describe('CwaTipTapEditor while a Publish, Delete or Add runs', () => {
  const NAME = sharedTextName(LIVE, 'html')

  async function busyOnLive() {
    const busy = ref<false | string>(false)
    alpha89.busy = busy
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    const { editor, wrapper } = await mountShared(LIVE, 'me')
    const provider = server.providers(NAME).at(-1)!
    return { busy, editor, wrapper, provider, held: () => provider.stateless.filter(payload => payload.includes('hold')) }
  }

  test('a reason the module gives that this editor does not know still locks the text, with a plain notice, and is never sent as a hold', async () => {
    const { busy, editor, wrapper, held } = await busyOnLive()

    busy.value = 'beingDeleted'
    await nextTick()

    expect([locked(editor()), wrapper.find('.cwa-tiptap-held').text(), held()]).toEqual([true, 'Locked while a change elsewhere runs…', []])
  })

  test('a Publish of another component neither locks this text nor holds it for anyone', async () => {
    alpha89.on = '/component/html_contents/2'
    const { busy, editor, held } = await busyOnLive()

    busy.value = 'publishing'
    await nextTick()

    expect([locked(editor()), held()]).toEqual([false, []])
  })

  async function heldElsewhere() {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    const { editor, wrapper } = await mountShared(LIVE, 'me')
    editor().commands.setTextSelection(4)
    editor().view.focus()
    holds(NAME).set('elsewhere', { reason: 'publishing', until: Date.now() + 30_000 })
    await nextTick()
    return { editor, wrapper, release: () => holds(NAME).delete('elsewhere') }
  }

  test('another window\'s hold keeps this window\'s focus and caret, and what is typed here changes nothing', async () => {
    const { editor } = await heldElsewhere()

    type(editor(), 'typed')
    await nextTick()

    expect([editor().getHTML(), editor().isEditable, editor().view.hasFocus(), editor().state.selection.from, locked(editor())]).toEqual(['<p>Hello</p>', true, true, 4, true])
  })

  test.each([['z', { ctrlKey: true }], ['y', { ctrlKey: true }], ['Z', { ctrlKey: true, shiftKey: true }]])('another window\'s hold refuses an undo or redo key (%s), which would write the shared text straight past the lock %o', async (key, modifiers) => {
    const { editor, release } = await heldElsewhere()
    release()
    await nextTick()
    type(editor(), '!')
    if (key.toLowerCase() === 'y' || key === 'Z') {
      editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))
    }
    await nextTick()
    const before = editor().getHTML()
    holds(NAME).set('elsewhere', { reason: 'publishing', until: Date.now() + 30_000 })
    await nextTick()

    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers }))
    await nextTick()

    expect([editor().getHTML(), locked(editor())]).toEqual([before, true])
  })

  test('the undo key a hold refuses works again once the hold is released', async () => {
    const { editor, release } = await heldElsewhere()
    release()
    await nextTick()
    type(editor(), '!')

    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))
    await nextTick()

    expect(editor().getHTML()).toBe('<p>Hello</p>')
  })

  test('keys that move the caret are refused once keys are kept, so what was kept goes in where it was typed, and work while none are', async () => {
    const { editor } = await heldElsewhere()
    const moves = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      editor().view.dom.dispatchEvent(event)
      return event.defaultPrevented
    }
    const beforeKept = moves('Home')

    press(editor(), 'a')

    expect([beforeKept, ...['Home', 'End', 'ArrowLeft', 'ArrowUp', 'PageDown'].map(moves)]).toEqual([false, true, true, true, true, true])
  })

  test('a forward Delete typed while held is kept and goes in in order once the hold is released', async () => {
    const { editor, release } = await heldElsewhere()

    ;['a', 'Delete', 'b'].forEach(key => press(editor(), key))
    release()

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helabo</p>'))
  })

  test('keys typed while a Publish elsewhere holds the draft go into the published version\'s text once the page moves there', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello</p>') as never })
    server.seeds[DRAFT_TEXT] = '<p>Hello</p>'
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(DRAFT, 'me')
    editor().commands.setTextSelection(4)
    editor().view.focus()
    holds(DRAFT_TEXT).set('elsewhere', { reason: 'publishing', until: Date.now() + 30_000 })
    await nextTick()
    server.latency.ms = 50

    ;['a', 'b'].forEach(key => press(editor(), key))
    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await moveTo(LIVE)
    await vi.waitFor(() => expect(server.serverText(LIVE_TEXT)).toContain('Helablo'))

    expect(editor().getText()).toBe('Helablo')
  })

  test.each([['the page moves first', false], ['its server hands the text over first', true]])('a window whose text moves to a new draft\'s text is never shown read-only, and keeps its focus to type into the draft, when %s', async (_, handed) => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    server.seeds[DRAFT_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(LIVE, 'me')
    editor().commands.focus('end')
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    server.latency.ms = 50
    const seen: boolean[] = []
    const observer = new MutationObserver(() => seen.push([...document.querySelectorAll('.ProseMirror')].some(text => text.getAttribute('aria-readonly') === 'true')))
    observer.observe(document.body, { subtree: true, childList: true, attributes: true })

    if (handed) {
      handedOff(1, '<p>Hello</p>')
      await vi.waitFor(() => expect(server.providers(DRAFT_TEXT).some(provider => provider.synced) && isShared(editor())).toBe(true))
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    $cwa.resourcesManager.storeResource({ resource: draft(handed ? 1 : 3, '<p>Hello</p>') as never })
    await moveTo(DRAFT)
    await vi.waitFor(() => expect(server.providers(DRAFT_TEXT).some(provider => provider.synced) && editor().view.hasFocus()).toBe(true))
    type(editor(), 'abc')
    await vi.waitFor(() => expect(server.serverText(DRAFT_TEXT)).toContain('abc'))
    observer.disconnect()

    expect([seen.filter(Boolean).length, editor().getText()]).toEqual([0, 'Helloabc'])
  })

  test.each([[[] as string[]], [['Home']], [['End']]])('every key typed while the editor moves from a deleted draft to the published version\'s text goes into it, in order, also after %o', async (first) => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello</p>') as never })
    server.seeds[DRAFT_TEXT] = '<p>Hello</p>'
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(DRAFT, 'me')
    editor().commands.focus('end')
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    server.latency.ms = 50

    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await moveTo(LIVE)
    ;[...first, 'a', 'b', 'c'].forEach(key => press(editor(), key))
    await vi.waitFor(() => expect(server.serverText(LIVE_TEXT)).toContain('abc'))

    expect(editor().getText()).toBe('Helloabc')
  })

  test('keys typed while the editor moves to another text are held after a shortcut that types nothing', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello</p>') as never })
    server.seeds[DRAFT_TEXT] = '<p>Hello</p>'
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(DRAFT, 'me')
    editor().commands.focus('end')
    await vi.waitFor(() => expect(editor().isFocused).toBe(true))
    server.latency.ms = 50

    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await moveTo(LIVE)
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', ctrlKey: true, bubbles: true, cancelable: true }))
    ;['x', 'y'].forEach(key => press(editor(), key))
    await vi.waitFor(() => expect(server.serverText(LIVE_TEXT)).toContain('xy'))

    expect(editor().getText()).toContain('xy')
  })

  test.each([['ends first', true], ['only moves', false]])('a window typing on a draft a Publish elsewhere holds keeps its focus and caret in the published version\'s editor at every moment when the draft %s', async (_, ends) => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    $cwa.resourcesManager.storeResource({ resource: draft(3, '<p>Hello</p>') as never })
    server.seeds[DRAFT_TEXT] = '<p>Hello</p>'
    server.seeds[LIVE_TEXT] = '<p>Hello</p>'
    const { moveTo, editor } = await mountShared(DRAFT, 'me')
    editor().commands.setTextSelection(3)
    editor().view.focus()
    holds(DRAFT_TEXT).set('elsewhere', { reason: 'publishing', until: Date.now() + 30_000 })
    await nextTick()
    server.latency.ms = 50
    const seen: boolean[] = []
    const read = () => seen.push(!!document.querySelector('.ProseMirror')?.contains(document.activeElement) && [...document.querySelectorAll('.ProseMirror')].every(text => text.getAttribute('contenteditable') === 'true'))
    const observer = new MutationObserver(read)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true })
    document.addEventListener('focusout', read)

    ends && server.endText(DRAFT_TEXT)
    await nextTick()
    $cwa.resourcesManager.removeResource({ resource: DRAFT } as never)
    await moveTo(LIVE)
    await vi.waitFor(() => expect(server.providers(LIVE_TEXT).some(provider => provider.synced) && isShared(editor()) && !locked(editor()) && editor().view.hasFocus()).toBe(true))

    observer.disconnect()
    document.removeEventListener('focusout', read)

    expect([seen.filter(focused => !focused).length, editor().view.hasFocus(), editor().state.selection.from]).toEqual([0, true, 3])
  })

  test('keys typed while another window holds the text go in where the caret was, in order, once the hold is released', async () => {
    const { editor, release } = await heldElsewhere()

    ;['a', 'b', 'Backspace', 'c'].forEach(key => press(editor(), key))
    await nextTick()
    const whileHeld = editor().getHTML()
    release()
    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helaclo</p>'))

    expect(whileHeld).toBe('<p>Hello</p>')
  })

  test('a shortcut pressed while held, such as undo, is refused but the keys typed after it are still kept', async () => {
    const { editor, release } = await heldElsewhere()

    press(editor(), 'a')
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }))
    press(editor(), 'b')
    release()

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helablo</p>'))
  })

  test('keys typed while held are never typed once the editor is gone, and the page\'s keys are its own again', async () => {
    const { editor, wrapper, release } = await heldElsewhere()
    const view = editor().view

    press(editor(), 'a')
    wrapper.unmount()
    const pageKey = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      document.body.dispatchEvent(event)
      return event.defaultPrevented
    }
    const beforeRelease = pageKey('b')
    release()
    await new Promise(resolve => setTimeout(resolve, 20))

    expect([view.state.doc.textContent, beforeRelease, pageKey('c')]).toEqual(['Hello', false, false])
  })

  test('while held, the notice says what typed is kept for', async () => {
    const { wrapper } = await heldElsewhere()

    expect(wrapper.find('.cwa-tiptap-held').text()).toBe('Publishing… What you type goes in once it is done.')
  })

  test('a held text still reads as read-only once the page takes off the read-only mark it gave the editor while it could not be edited', async () => {
    const { editor } = await heldElsewhere()

    editor().view.dom.removeAttribute('aria-readonly')
    await new Promise(resolve => setTimeout(resolve))

    expect(locked(editor())).toBe(true)
  })

  test('a change from another window still arrives while the text is held', async () => {
    const { editor } = await heldElsewhere()

    server.typeElsewhere(NAME, 'Elsewhere ')

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Elsewhere Hello</p>'))
  })

  test('once the hold is released, typing goes in where the caret was, with no click', async () => {
    const { editor, release } = await heldElsewhere()
    release()
    await nextTick()

    type(editor(), '!')

    expect([editor().getHTML(), locked(editor())]).toEqual(['<p>Hel!lo</p>', false])
  })

  test('this window\'s action makes the text read-only, shows why, and holds the text for every window', async () => {
    const { busy, editor, wrapper, held } = await busyOnLive()

    busy.value = 'publishing'
    await nextTick()

    expect([locked(editor()), wrapper.find('.cwa-tiptap-held').text(), held()]).toEqual([true, 'Publishing… What you type goes in once it is done.', [JSON.stringify({ hold: 'publishing' })]])
  })

  test('once it ends, the text is editable again and released for every window', async () => {
    const { busy, editor, wrapper, held } = await busyOnLive()
    busy.value = 'deleting'
    await nextTick()

    busy.value = false
    await nextTick()

    expect([locked(editor()), wrapper.find('.cwa-tiptap-held').exists(), held()]).toEqual([false, false, [JSON.stringify({ hold: 'deleting' }), JSON.stringify({ hold: false })]])
  })

  test('an editor unmounted while its own Publish runs leaves no key listener on the page', async () => {
    const { busy, wrapper } = await busyOnLive()
    const [added, removed] = [vi.spyOn(window, 'addEventListener'), vi.spyOn(window, 'removeEventListener')]
    const listening = () => {
      const keys = (spy: typeof added) => spy.mock.calls.filter(([type]) => String(type) === 'keydown').map(([, listener]) => listener)
      return keys(added).filter(listener => !keys(removed).includes(listener)).length
    }
    busy.value = 'publishing'
    await nextTick()
    const whileHeld = listening()

    wrapper.unmount()
    await nextTick()

    expect([whileHeld, listening()]).toEqual([1, 0])
  })

  test('an editor unmounted while its action runs releases the text, though another editor in the tab still holds it', async () => {
    const { busy, wrapper, held } = await busyOnLive()
    busy.value = 'deleting'
    await nextTick()
    await mountShared(LIVE, 'me')

    wrapper.unmount()
    busy.value = false
    await nextTick()

    expect(held()).toEqual([JSON.stringify({ hold: 'deleting' }), JSON.stringify({ hold: false })])
  })

  test('an action that ends while its editor is let go of the text, and the text is kept open in the tab, still releases it', async () => {
    const { busy, wrapper, held } = await busyOnLive()
    busy.value = 'deleting'
    await nextTick()
    await mountShared(LIVE, 'me')

    await wrapper.setProps({ disabled: true })
    busy.value = false
    await nextTick()

    expect(held()).toEqual([JSON.stringify({ hold: 'deleting' }), JSON.stringify({ hold: false })])
  })

  test('a flush while it runs still asks the site\'s server to save, and resolves with its answer', async () => {
    const { busy, editor, provider } = await busyOnLive()
    editor().commands.insertContentAt(6, '!')
    busy.value = 'publishing'
    await nextTick()
    server.answer.stateless = (_, payload) => setTimeout(() => answerFlush(provider, payload, { saved: draft(1, '<p>Hello!</p>') }), 10)

    await expect(savers.at(-1)!.flush()).resolves.toEqual(expect.objectContaining({ '@id': DRAFT, 'html': '<p>Hello!</p>' }))
  })

  test('with a saver that has no busy, as @cwa/nuxt alpha.88\'s, the text stays editable and is never held', async () => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    const { editor, wrapper } = await mountShared(LIVE, 'me')
    editor().commands.insertContentAt(6, '!')
    await nextTick()

    expect([locked(editor()), wrapper.find('.cwa-tiptap-held').exists(), server.providers(NAME).flatMap(provider => provider.stateless).filter(payload => payload.includes('hold'))]).toEqual([false, false, []])
  })

  test('another window\'s hold makes the text read-only here, showing why, until it is released', async () => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    const { editor, wrapper } = await mountShared(LIVE, 'me')

    holds(NAME).set('elsewhere', { reason: 'publishing', until: Date.now() + 30_000 })
    await nextTick()
    const whileHeld = [locked(editor()), wrapper.find('.cwa-tiptap-held').text()]
    holds(NAME).delete('elsewhere')
    await nextTick()

    expect([whileHeld, locked(editor()), wrapper.find('.cwa-tiptap-held').exists()]).toEqual([[true, 'Publishing… What you type goes in once it is done.'], false, false])
  })

  test('a hold left in the text past its end never makes it read-only, and one that ends while shown frees it then', async () => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    holds(NAME).set('left', { reason: 'deleting', until: Date.now() - 1 })
    const { editor, wrapper } = await mountShared(LIVE, 'me')
    const stale = [locked(editor()), wrapper.find('.cwa-tiptap-held').exists()]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    holds(NAME).set('ending', { reason: 'publishing', until: Date.now() + 1000 })
    await nextTick()
    const shown = locked(editor())

    await vi.advanceTimersByTimeAsync(1000)
    await nextTick()

    expect([stale, shown, locked(editor()), wrapper.find('.cwa-tiptap-held').exists()]).toEqual([[false, false], true, false, false])
  })

  test('a text both held and waiting on someone\'s answer shows only why it is held, and is editable only once both end', async () => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    const { editor, wrapper } = await mountShared(LIVE, 'me')
    const states = server.serverStates(NAME)

    setMine(states, { holds: { elsewhere: { reason: 'deleting', until: Date.now() + 30_000 } }, applying: true })
    await nextTick()
    const both = [locked(editor()), wrapper.findAll('[role="status"]').map(notice => notice.text())]
    setMine(states, { holds: {} })
    await nextTick()
    const waiting = [locked(editor()), wrapper.findAll('[role="status"]').map(notice => notice.text())]
    setMine(states, { applying: false })
    await nextTick()

    expect([both, waiting, locked(editor())]).toEqual([[true, ['Deleting…']], [true, ['Waiting for someone to choose which text to keep…']], false])
  })

  test('a text edited alone, built while an Add runs, writes typing to its model once the Add ends', async () => {
    const busy = ref<false | string>(false)
    alpha89.busy = busy
    alpha89.on = NEW
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: { ...live(), '@id': NEW } as never })
    busy.value = 'adding'
    const wrapper = mount(CwaTipTapEditor, { props: { model: model(() => NEW) as never, iri: NEW, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(editorOf(wrapper)).toBeDefined())
    const whileAdding = locked(editorOf(wrapper)!)

    busy.value = false
    await nextTick()
    editorOf(wrapper)!.commands.insertContentAt(6, ' typed')

    expect([whileAdding, locked(editorOf(wrapper)!), writes.at(-1)]).toEqual([true, false, [NEW, '<p>Hello typed</p>']])
  })
})

describe('CwaTipTapEditor on a shared text the page stores again', () => {
  const NAME = sharedTextName(LIVE, 'html')
  const refreshes = () => server.providers(NAME).flatMap(provider => provider.stateless).filter(payload => payload === 'refresh').length

  test('the page storing new HTML for the resource it shows asks the server to read the text again', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    await mountShared(LIVE, 'me')

    $cwa.resourcesManager.storeResource({ resource: { ...live('<p>Restored</p>'), _metadata: { ...live()._metadata, version: 2 } } as never })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(refreshes()).toBe(1)
  })
})

describe('CwaTipTapEditor while the site\'s server saves typing that goes on', () => {
  const NAME = sharedTextName(LIVE, 'html')

  test('a save the server stored and answered is never shown as not confirmed 15 seconds later', async () => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    const { editor, told } = await mountShared(LIVE, 'me')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    editor().commands.insertContentAt(6, ' a')
    told({ saving: true })
    storedAt(NAME, LIVE, 2, '<p>Hello a</p>')
    told({ saved: live('<p>Hello a</p>') })
    editor().commands.insertContentAt(end(editor()), ' b')
    await vi.advanceTimersByTimeAsync(16_000)

    expect(savers.at(-1)!.failed.mock.calls).toEqual([])
  })
})

describe('CwaTipTapEditor while another window types in the shared text', () => {
  const NAME = sharedTextName(LIVE, 'html')

  test('marks this window\'s saver pending once until the next save, so a Publish here waits for that typing to be saved', async () => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    const { told } = await mountShared(LIVE, 'me')
    const { pending } = savers.at(-1)!

    server.typeElsewhere(NAME, 'B ')
    server.typeElsewhere(NAME, 'B ')
    const once = pending.mock.calls.length
    told({ saved: live('<p>B B Hello</p>') })
    server.typeElsewhere(NAME, 'B ')

    expect([once, pending.mock.calls.length]).toEqual([1, 2])
  })

  test('the server\'s own changes, to the stored marker, a change from outside or a hold, mark nothing pending', async () => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    await mountShared(LIVE, 'me')
    const records = server.serverRecords(NAME)

    storedAt(NAME, LIVE, 2, '<p>Hello</p>')
    outsideOf(records).set('saved', new Uint8Array([0]))
    setMine(server.serverStates(NAME), { applying: true, holds: { elsewhere: { reason: 'publishing', until: Date.now() + 30_000 } } })

    expect(savers.at(-1)!.pending).not.toHaveBeenCalled()
  })

  test.each([
    ['a change from outside the server applies', () => outsideOf(server.serverRecords(NAME)).set('since', 1)],
    ['typing the server takes back out of a locked text', () => server.providers(NAME).forEach(provider => provider.emit('stateless', { payload: JSON.stringify({ takenOut: true }) }))],
  ])('%s, changing the text as the server, marks nothing pending', async (_, told) => {
    useCwa().resourcesManager.storeResource({ resource: live() as never })
    server.seeds[NAME] = '<p>Hello</p>'
    await mountShared(LIVE, 'me')
    const doc = server.serverDoc(NAME)

    doc.transact(() => createTexts([]).replace(doc, '<p>Restored</p>'))
    told()

    expect(savers.at(-1)!.pending).not.toHaveBeenCalled()
  })
})

describe('CwaTipTapEditor editing alone while an Add runs', () => {
  test('still shows what another admin saved while the model is busy', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: { ...live(), '@id': NEW } as never })
    const html = ref('<p>Hello</p>')
    const busy = ref<false | string>('adding')
    const wrapper = mount(CwaTipTapEditor, { props: { model: { ...model(() => NEW), model: computed({ get: () => html.value, set: () => {} }), busy } as never, iri: NEW, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(editorOf(wrapper)).toBeDefined())

    html.value = '<p>Saved elsewhere</p>'

    await vi.waitFor(() => expect([editorOf(wrapper)!.getHTML(), locked(editorOf(wrapper)!)]).toEqual(['<p>Saved elsewhere</p>', true]))
  })

  test('is read-only, showing why, while the field\'s model is busy, and editable again once it is not', async () => {
    const $cwa = useCwa()
    $cwa.resourcesManager.storeResource({ resource: { ...live(), '@id': NEW } as never })
    const busy = ref<false | string>(false)
    const wrapper = mount(CwaTipTapEditor, { props: { model: { ...model(() => NEW), busy } as never, iri: NEW, field: 'html' }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(editorOf(wrapper)?.isEditable).toBe(true))

    busy.value = 'adding'
    await nextTick()
    const adding = [locked(editorOf(wrapper)!), wrapper.find('.cwa-tiptap-held').text()]
    busy.value = false
    await nextTick()

    expect([adding, locked(editorOf(wrapper)!), wrapper.find('.cwa-tiptap-held').exists()]).toEqual([[true, 'Adding… What you type goes in once it is done.'], false, false])
  })
})
