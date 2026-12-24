import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, ref } from 'vue'
import type { Editor } from '@tiptap/core'
import { BubbleMenu } from '@tiptap/vue-3/menus'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaRealtime, useCwaScreen } from '#imports'
import { useCwa } from '#imports'
import { CwaUiLinkPopover } from '#components'
import { managerPanelOf } from '#cwa/admin/editing/manager-panel'
import ManagerPanel from '#cwa/templates/components/main/admin/resource-manager/_parts/ManagerPanel.vue'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { FIELD, fakeRelay as server } from '../../../test/utils/fake-relay'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('@hocuspocus/provider', async () => (await import('../../../test/utils/fake-relay')).fakeRelay.hocuspocus)
vi.mock('../co-editing/socket', async importOriginal => (await import('../../../test/utils/fake-relay')).fakeRelay.tabbed(await importOriginal<typeof import('../co-editing/socket')>()))
const screen = vi.hoisted(() => ({ touch: undefined as unknown as { value: boolean } }))
mockNuxtImport<typeof useCwaScreen>('useCwaScreen', () => () => ({ mobile: computed(() => false), tablet: computed(() => false), desktop: computed(() => true), widescreen: computed(() => false), touch: screen.touch as never }))
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => true, on: () => () => {} }))

const LIVE = '/component/html_contents/switch-live'
const ROOM = `${LIVE}#html@0`
const NEXT = `${LIVE}#html@1`
const STORED = '<p>Stored long ago</p>'
const mounted: VueWrapper[] = []

function model() {
  const $cwa = useCwa()
  return {
    model: computed<string | null | undefined>({ get: () => $cwa.resources.getResource(LIVE).value?.data?.html, set: () => {} }),
    remoteChange: computed(() => undefined),
    focusedBy: computed(() => []),
    focusListeners: { onFocusin: vi.fn(), onFocusout: vi.fn(), onPointerdown: vi.fn() },
    state: computed(() => ({ status: 'idle', waiting: false, slow: false })),
    editorKey: { iri: () => LIVE, field: 'html' },
    readOnly: computed(() => false),
  }
}

const isShared = (editor: Editor | undefined) => !!editor?.extensionManager.extensions.some(extension => extension.name === 'collaboration')
const readOnly = (editor: Editor) => editor.view.dom.getAttribute('aria-readonly') === 'true'
const settled = async () => {
  await new Promise(resolve => setTimeout(resolve, 5))
  await flushPromises()
}

async function selected() {
  const $cwa = useCwa()
  $cwa.admin.toggleEdit(true)
  const ignoreSignOut = vi.spyOn($cwa.admin, 'toggleEdit').mockImplementation(() => {})
  onTestFinished(() => {
    ignoreSignOut.mockRestore()
    $cwa.admin.toggleEdit(false)
    $cwa.admin.resourceStackManager.resetStack(true)
  })
  await $cwa.admin.resourceStackManager.selectStack([{ iri: LIVE, domElements: ref([]), displayName: 'Text', clickTarget: document.body }] as never, 'page')
}

async function shared({ touch = false, html = '<p>Hello</p>' } = {}) {
  screen.touch = ref(touch)
  touch && await selected()
  useCwa().resourcesManager.storeResource({ resource: { '@id': LIVE, '@type': 'HtmlContent', 'html': STORED, '_metadata': { persisted: true, version: 1, publishable: { published: true } } } as never })
  server.seeds[ROOM] = html
  const wrapper = mount(CwaTipTapEditor, { props: { model: model() as never, iri: LIVE, field: 'html' }, attachTo: document.body })
  const bar = mount(defineComponent(() => () => {
    const panel = managerPanelOf(useCwa()).value
    return panel ? h(ManagerPanel, { key: panel.key, panel, entry: () => document.querySelector<HTMLElement>('[data-testid="manager-panel-back"]') }) : undefined
  }), { attachTo: document.body })
  mounted.push(wrapper, bar)
  const editor = () => (wrapper.vm as unknown as { editor: Editor }).editor
  await vi.waitFor(() => expect(isShared(editor())).toBe(true), { timeout: 4000 })
  return {
    wrapper,
    bar,
    editor,
    title: () => bar.find('[data-testid="manager-panel-title"]').exists() ? bar.get('[data-testid="manager-panel-title"]').text() : undefined,
    lock: async () => {
      server.lock(ROOM)
      await vi.waitFor(() => expect(server.heard(ROOM).some(heard => heard.type === 'locked')).toBe(true))
    },
    unlock: (html: string) => {
      server.seedRoom(NEXT, ROOM, html)
      server.unlock(ROOM, { opId: 'op-1', epoch: 1, base: server.save(ROOM) })
    },
  }
}

function caretOf(name: string, userId: string) {
  const provider = server.providers(name).at(-1)!
  const theirs = new Awareness(new Y.Doc())
  const at = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(provider.document.getXmlFragment(FIELD), 0))
  theirs.setLocalState({ user: { userId, color: '#a8a29e' }, cursor: { anchor: at, head: at } })
  applyAwarenessUpdate(provider.awareness, encodeAwarenessUpdate(theirs, [theirs.clientID]), 'test')
}

const caretLabels = () => [...document.querySelectorAll('.cwa-tiptap-caret-label')].map(label => label.textContent)

afterEach(() => {
  vi.useRealTimers()
  mounted.splice(0).reverse().forEach(wrapper => wrapper.unmount())
  useCwa().resourcesManager.removeResource({ resource: LIVE } as never)
  server.reset()
  document.body.innerHTML = ''
})

describe('CwaTipTapEditor across a lock and a room switch', () => {
  test('the touch panel stays open under a lock, and across the switch, where its buttons format the new room\'s text', async () => {
    const { editor, title, bar, lock, unlock } = await shared({ touch: true })
    editor().commands.setTextSelection({ from: 1, to: 6 })
    editor().view.dom.focus()
    await settled()
    const opened = title()

    await lock()
    await settled()
    const underLock = title()
    unlock('<p>Hello there</p>')
    await vi.waitFor(() => expect(server.open()).toEqual([NEXT]))
    await vi.waitFor(() => expect(editor().getText()).toBe('Hello there'))
    await settled()
    const afterSwitch = title()
    editor().commands.setTextSelection({ from: 1, to: 6 })
    await bar.findAll('button').find(button => (button.attributes('aria-label') ?? button.text()) === 'Bold')!.trigger('click')
    await settled()

    expect([opened, underLock, afterSwitch, editor().getHTML()]).toEqual(['Text', 'Text', 'Text', '<p><strong>Hello</strong> there</p>'])
  })

  test('a link popover open over the selection stays open across the switch, and applies to the same words in the new room', async () => {
    const { editor, wrapper, lock, unlock } = await shared({ html: '<p>Hello there</p>' })
    editor().commands.setTextSelection({ from: 7, to: 12 })
    editor().view.focus()
    await wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Link')!.trigger('click')
    await settled()

    await lock()
    unlock('<p>Oh Hello there</p>')
    await vi.waitFor(() => expect(editor().getText()).toBe('Oh Hello there'))
    await settled()
    const open = wrapper.findComponent(CwaUiLinkPopover).exists() && wrapper.getComponent(CwaUiLinkPopover).props('open')
    wrapper.getComponent(CwaUiLinkPopover).vm.$emit('apply', { href: '/b', newTab: false })
    await settled()

    expect([open, editor().getHTML()]).toEqual([true, '<p>Oh Hello <a href="/b">there</a></p>'])
  })

  test('other people\'s carets show again in the new room, and this window\'s caret is offered there as before', async () => {
    const { editor, lock, unlock } = await shared()
    caretOf(ROOM, '/users/sam')
    await vi.waitFor(() => expect(caretLabels()).toEqual(['Someone']))
    const mine = server.providers(ROOM).at(-1)!.awareness.getLocalState()?.user

    await lock()
    unlock('<p>Hello there</p>')
    await vi.waitFor(() => expect(editor().getText()).toBe('Hello there'))
    caretOf(NEXT, '/users/sam')

    await vi.waitFor(() => expect([caretLabels(), server.providers(NEXT).at(-1)!.awareness.getLocalState()?.user]).toEqual([['Someone'], mine]))
  })

  test('a room switch never shows the stored HTML, nor an empty text, on the way', async () => {
    const { editor, lock, unlock } = await shared()
    const seen = new Set<string>()
    const look = () => document.querySelectorAll('.ProseMirror').forEach(text => seen.add(text.textContent ?? ''))
    const watcher = new MutationObserver(look)
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true })
    look()

    await lock()
    server.latency.ms = 50
    unlock('<p>Hello there</p>')
    await vi.waitFor(() => expect(server.open()).toEqual([NEXT]))
    await vi.waitFor(() => expect(editor().getText()).toBe('Hello there'))
    await settled()
    watcher.disconnect()

    expect([...seen].sort()).toEqual(['Hello', 'Hello there'])
  })

  test('when a lock expires unrenewed after 20 seconds, the keys held go into the editor at the caret, and it is editable again', async () => {
    const { editor, wrapper } = await shared()
    editor().commands.setTextSelection(6)
    editor().view.focus()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    server.lock(ROOM)
    await vi.advanceTimersByTimeAsync(0)
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }))

    await vi.advanceTimersByTimeAsync(20_000 - 1)
    const before = [editor().getText(), readOnly(editor())]
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)

    expect([before, editor().getText(), readOnly(editor()), wrapper.find('.cwa-tiptap-held').exists(), server.heard(ROOM).map(heard => heard.type).filter(type => type !== 'start')]).toEqual([['Hello', true], 'Hellox', false, false, ['locked', 'resync']])
  })
})
