import { afterEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaFieldSaver, useCwaRealtime } from '#imports'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import { CwaEvents } from '#cwa/events/cwa-events'
import { CWA_EVENTS } from '#cwa/events/event-map'
import * as Y from 'yjs'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { KEEPLESS_MESSAGE } from '../co-editing/conflict'
import { editorSessions as sessions } from '../../../test/utils/editor-session'
import { LIVE, TEXT, editorOf, isShared, pageOf, readOnly, resourceModel, unmountAll, wait } from '../../../test/utils/editor-field'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('../co-editing/text-session', async original => ({ ...await original<typeof import('../co-editing/text-session')>(), useTextSession: (await import('../../../test/utils/editor-session')).editorSessions.useTextSession }))

const current = vi.hoisted(() => ({ cwa: undefined as unknown }))
const saver = vi.hoisted(() => ({ calls: [] as unknown[][], popovers: [] as { keepMine: () => unknown, value?: unknown }[] }))
const events = new CwaEvents(CWA_EVENTS)
mockNuxtImport('useCwa', () => () => current.cwa)
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => true, on: () => () => {} }))
mockNuxtImport<typeof useCwaFieldSaver>('useCwaFieldSaver', () => () => ({
  pending: () => saver.calls.push(['pending']),
  saving: () => saver.calls.push(['saving']),
  saved: () => saver.calls.push(['saved']),
  failed: (message: string) => saver.calls.push(['failed', message]),
  conflict: (change: { keepMine: () => unknown, value?: unknown }) => {
    saver.popovers.push(change)
    saver.calls.push(['conflict'])
  },
  resolved: () => saver.calls.push(['resolved']),
  remoteChange: computed(() => undefined),
}) as unknown as CwaFieldSaver)

const mounted: VueWrapper[] = []

const lineOf = (room: Y.Doc) => (room.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText

const restoreOver = (room: Y.Doc) => {
  lineOf(room).delete(11, 5)
  lineOf(room).delete(0, 5)
  lineOf(room).insert(0, 'Howdy')
}

async function kept(html = '<p>Hello there</p>') {
  const model = resourceModel(html)
  sessions.seeds[TEXT] = html
  current.cwa = pageOf(events, () => model.stored.value).cwa
  const wrapper = mount(CwaTipTapEditor, { props: { model: model.field as never, iri: LIVE, field: 'html' }, attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => editorOf(wrapper)!
  await vi.waitFor(() => expect([isShared(editor()), editor().isEditable]).toEqual([true, true]))
  const fake = sessions.last()
  const button = (text: string) => wrapper.findAll('.cwa-tiptap-conflict-button').find(found => found.text() === text)
  const held = () => wrapper.find('.cwa-tiptap-held').exists()
  const typeMine = async () => {
    editor().commands.setTextSelection(12)
    editor().commands.insertContent(' mine')
    editor().view.focus()
    await nextTick()
  }
  const restore = async (edit = restoreOver, notice?: string) => {
    fake.lock()
    await nextTick()
    fake.unlock({ edit, lost: true, notice })
    await wait(10)
  }
  return { wrapper, editor, fake, session: fake.session, button, held, typeMine, restore }
}

afterEach(() => {
  saver.calls.length = 0
  saver.popovers.length = 0
  unmountAll(mounted)
  sessions.reset()
  document.body.innerHTML = ''
})

describe('CwaTipTapEditor: Keep mine as the window\'s typing', () => {
  test('keys typed straight after Keep mine go in after the kept words, with no held note', async () => {
    const { editor, button, held, typeMine, restore } = await kept()
    await typeMine()
    await restore()
    const offered = editor().getText()

    await button('Keep mine')!.trigger('click')
    const editable = editor().isEditable
    editor().commands.insertContent('xy')
    await wait(10)

    expect([offered, editable, editor().getText(), sessions.text(TEXT), held()]).toEqual(['Howdy there', true, 'Howdy there minexy', 'Howdy there minexy', false])
  })

  test.each([
    ['at the caret', false, 'Howdy there mine'.length + 1],
    ['moved meanwhile', true, 1],
  ])('after Keep mine the caret is past the words put back at it, unless it moved; the focus is back in the text (%s)', async (_, moved, caret) => {
    const { editor, button, typeMine, restore } = await kept()
    await typeMine()
    await restore()
    editor().commands.setTextSelection(moved ? 1 : 'Howdy there'.length + 1)

    await button('Keep mine')!.trigger('click')
    await wait(10)

    expect([editor().state.selection.from, editor().view.hasFocus(), editor().getText()]).toEqual([caret, true, 'Howdy there mine'])
  })

  test.each(['popover', 'box'] as const)('the module popover\'s Keep mine and the editor box\'s Keep mine do the same (%s)', async (from) => {
    const { editor, button, typeMine, restore, session } = await kept()
    await typeMine()
    await restore()

    await (from === 'popover' ? saver.popovers.at(-1)!.keepMine() : button('Keep mine')!.trigger('click'))
    await wait(10)

    expect([session.conflict.value, editor().getText(), sessions.text(TEXT), editor().isEditable, readOnly(editor())]).toEqual([undefined, 'Howdy there mine', 'Howdy there mine', true, false])
  })

  test('Ctrl+Z straight after Keep mine changes nothing, not even typing the op left in', async () => {
    const { editor, button, typeMine, restore } = await kept()
    await typeMine()
    editor().commands.insertContent('!')
    await nextTick()
    await restore()
    await button('Keep mine')!.trigger('click')
    await wait(10)
    const after = editor().getText()

    editor().commands.undo()
    editor().view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))
    await wait(10)

    expect([after, editor().getText(), sessions.text(TEXT)]).toEqual(['Howdy there mine!', 'Howdy there mine!', 'Howdy there mine!'])
  })

  test('a Keep mine that can\'t go in shows Copy and Use theirs with why the text changed and the sentence to copy them, and no failed status', async () => {
    const { wrapper, editor, fake, button, typeMine, restore } = await kept()
    await typeMine()
    await restore(restoreOver, 'Restored by Ann')
    const live = fake.current()!.doc
    live.transact(() => {
      const fragment = live.getXmlFragment('default')
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText('Other')])
      fragment.delete(0, 1)
      fragment.insert(0, [paragraph])
    }, 'elsewhere')
    await wait(10)

    await button('Keep mine')!.trigger('click')
    await wait(10)
    const buttons = wrapper.findAll('.cwa-tiptap-conflict-button').map(found => found.text())

    expect([buttons, wrapper.find('.cwa-tiptap-conflict-text').text(), saver.calls.filter(call => call[0] === 'failed'), editor().getText()]).toEqual([['Use theirs', 'Copy'], `This text was changed (Restored by Ann) before your last edits were saved. ${KEEPLESS_MESSAGE}`, [], 'Other'])
  })
})
