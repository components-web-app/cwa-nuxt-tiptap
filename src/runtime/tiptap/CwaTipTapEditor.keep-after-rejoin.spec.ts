import { afterEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, ref } from 'vue'
import type { Ref } from 'vue'
import type { Editor } from '@tiptap/core'
import { BubbleMenu } from '@tiptap/vue-3/menus'
import { CwaUiLinkPopover } from '#components'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaRealtime } from '#imports'
import { CwaEvents } from '#cwa/events/cwa-events'
import { CWA_EVENTS } from '#cwa/events/event-map'
import * as Y from 'yjs'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { editorSessions as sessions } from '../../../test/utils/editor-session'
import { LIVE, TEXT, editorOf, endOf, isShared, pageOf, pressKey, readOnly, resourceModel, unmountAll, wait } from '../../../test/utils/editor-field'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('../co-editing/text-session', async original => ({ ...await original<typeof import('../co-editing/text-session')>(), useTextSession: (await import('../../../test/utils/editor-session')).editorSessions.useTextSession }))

const current = vi.hoisted(() => ({ cwa: undefined as unknown }))
const events = new CwaEvents(CWA_EVENTS)
mockNuxtImport('useCwa', () => () => current.cwa)
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => true, on: () => () => {} }))
const mounted: VueWrapper[] = []


async function locked(html = '<p>Hello</p>', at = 4, shown?: Ref<boolean>) {
  const model = resourceModel(html)
  sessions.seeds[TEXT] = html
  current.cwa = pageOf(events, () => model.stored.value).cwa
  const props = { model: model.field as any, iri: LIVE, field: 'html' }
  const wrapper = shown ? mount(pageShowing(shown, props), { attachTo: document.body }) : mount(CwaTipTapEditor, { props, attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => editorOf(shown ? wrapper.findComponent(CwaTipTapEditor) : wrapper)!
  await vi.waitFor(() => expect([isShared(editor()), editor().isEditable]).toEqual([true, true]))
  const fake = sessions.last()
  editor().commands.setTextSelection(at)
  editor().view.focus()
  const press = (key: string, options: KeyboardEventInit = {}) => pressKey(key, options, editor().view.dom)
  const lock = async () => {
    fake.lock()
    await nextTick()
  }
  const buttons = () => wrapper.findAll('.cwa-tiptap-conflict-button').map(button => button.text())
  return { wrapper, editor, model, fake, session: fake.session, press, lock, buttons }
}

afterEach(() => {
  vi.useRealTimers()
  unmountAll(mounted)
  sessions.reset()
  document.body.innerHTML = ''
})

describe.each([true, false])('Keep mine on the conflict a rejoin shows after a take-out (focused in the editor before: %s)', (focusedBefore) => {
  test('the focus goes back to the text, nothing stays locked, and a click plus typing reaches the doc and the room', async () => {
    const { wrapper, editor, fake, session } = await locked('<p>one two three four five Hello</p>', 25)
    focusedBefore || editor().view.dom.blur()
    const first = fake.current()!
    fake.drop()
    await vi.waitFor(() => expect(fake.current() !== first && !!fake.current()).toBe(true))
    await nextTick()
    fake.deps.ports.lockInput()
    sessions.replace('<p>Hello</p>')(fake.current()!.doc)
    session.conflict.value = { text: 'one two three four five Hello', notice: 'taken out' }
    fake.deps.ports.unlockInput(true)
    await wait(10)
    const atConflict = { box: document.activeElement === wrapper.find('.cwa-tiptap-conflict').element, editable: editor().isEditable, readOnly: readOnly(editor()) }
    vi.mocked(session.keepMine).mockImplementation(async () => {
      session.keeping.value = true
      session.conflict.value = undefined
    })

    await wrapper.findAll('.cwa-tiptap-conflict-button')[0]!.trigger('click')
    await nextTick()
    const afterKeep = { focus: document.activeElement === editor().view.dom || editor().view.hasFocus(), active: document.activeElement?.tagName }
    fake.lock()
    await nextTick()
    sessions.replace('<p>one two three four five Hello</p>')(fake.current()!.doc)
    fake.unlock()
    session.keeping.value = false
    await wait(10)
    const unlocked = { editable: editor().isEditable, readOnly: readOnly(editor()), editables: editor().view.dom.getAttribute('contenteditable') }

    editor().commands.setTextSelection(endOf(editor()))
    editor().view.focus()
    const end = pressKey('End', {}, editor().view.dom)
    const key = pressKey('s', {}, editor().view.dom)
    editor().commands.insertContent(' six seven eight')
    await wait(10)

    expect([atConflict, afterKeep, unlocked, end.defaultPrevented, key.defaultPrevented, editor().getText(), sessions.text(TEXT)]).toEqual([
      { box: true, editable: false, readOnly: true },
      { focus: true, active: 'DIV' },
      { editable: true, readOnly: false, editables: 'true' },
      false,
      false,
      'one two three four five Hello six seven eight',
      'one two three four five Hello six seven eight',
    ])
  })
})

test('a Keep mine the server never answers leaves the text taking clicks and typing, in the doc and the room', async () => {
  const { wrapper, editor, fake, session } = await locked('<p>one two three four five Hello</p>', 25)
  const first = fake.current()!
  fake.drop()
  await vi.waitFor(() => expect(fake.current() !== first && !!fake.current()).toBe(true))
  await nextTick()
  fake.deps.ports.lockInput()
  sessions.replace('<p>Hello</p>')(fake.current()!.doc)
  session.conflict.value = { text: 'one two three four five Hello', notice: 'taken out' }
  fake.deps.ports.unlockInput(true)
  await wait(10)
  vi.mocked(session.keepMine).mockImplementation(async () => {
    session.keeping.value = true
    session.conflict.value = undefined
  })
  await wrapper.findAll('.cwa-tiptap-conflict-button')[0]!.trigger('click')
  session.ladder.value = 'waiting'
  await wait(10)

  editor().commands.setTextSelection(endOf(editor()))
  editor().view.focus()
  const key = pressKey('s', {}, editor().view.dom)
  editor().commands.insertContent(' six')
  await wait(10)

  expect([key.defaultPrevented, readOnly(editor()), editor().getText(), sessions.text(TEXT)]).toEqual([false, false, 'Hello six', 'Hello six'])
})

test('a long wait for the hello shows the text as locked, read-only with the held note, so nobody types into a text that looks editable', async () => {
  const { wrapper, editor, fake } = await locked()

  fake.deps.ports.lockInput()
  fake.session.awaiting.value = true
  await wait(10)

  expect([fake.session.locked.value, readOnly(editor()), wrapper.find('.cwa-tiptap-held').exists()]).toEqual([false, true, true])
})
