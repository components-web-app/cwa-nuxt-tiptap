import { afterEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, nextTick, ref } from 'vue'
import type { Ref } from 'vue'
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { BubbleMenu } from '@tiptap/vue-3/menus'
import { CwaUiLinkPopover } from '#components'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaRealtime } from '#imports'
import { CwaEvents } from '#cwa/events/cwa-events'
import { CWA_EVENTS } from '#cwa/events/event-map'
import * as Y from 'yjs'
import CwaTipTapEditor from './CwaTipTapEditor.vue'
import { editorSessions as sessions } from '../../../test/utils/editor-session'
import { axe } from '../../../test/utils/axe'
import { LIVE, TEXT, editorOf, isShared, pageOf, pressKey, readOnly, resourceModel, unmountAll, wait } from '../../../test/utils/editor-field'

vi.mock('#build/cwa-tiptap-config', () => ({ default: [] }))
vi.mock('../co-editing/text-session', async original => ({ ...await original<typeof import('../co-editing/text-session')>(), useTextSession: (await import('../../../test/utils/editor-session')).editorSessions.useTextSession }))

const current = vi.hoisted(() => ({ cwa: undefined as unknown }))
const events = new CwaEvents(CWA_EVENTS)
mockNuxtImport('useCwa', () => () => current.cwa)
mockNuxtImport<typeof useCwaRealtime>('useCwaRealtime', () => () => ({ peers: computed(() => []), send: () => true, on: () => () => {} }))

const HELD = 'Locked while a change elsewhere runs… What you type is kept until it is done.'
const mounted: VueWrapper[] = []

function pageShowing(shown: Ref<boolean>, props: InstanceType<typeof CwaTipTapEditor>['$props']) {
  return defineComponent({ render: () => shown.value ? h(CwaTipTapEditor, props) : null })
}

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

async function onAndOff(html = '<p>Hello</p>', at = 4) {
  const shown = ref(true)
  const on = await locked(html, at, shown)
  const ready = async () => {
    await vi.waitFor(() => expect(isShared(on.editor())).toBe(true))
    return on.editor()
  }
  const takeOff = async () => {
    shown.value = false
    await nextTick()
  }
  const putBack = async () => {
    shown.value = true
    await nextTick()
  }
  return { ...on, shown, ready, takeOff, putBack }
}

afterEach(() => {
  vi.useRealTimers()
  unmountAll(mounted)
  sessions.reset()
  document.body.innerHTML = ''
})

describe('CwaTipTapEditor while an operation locks its text', () => {
  test('a lock keeps this window\'s focus and caret, and what is typed here changes nothing', async () => {
    const { editor, lock } = await locked()
    await lock()

    editor().commands.insertContent('typed')
    await nextTick()

    expect([editor().getHTML(), editor().view.hasFocus(), editor().state.selection.from, readOnly(editor())]).toEqual(['<p>Hello</p>', true, 4, true])
  })

  test('keys pressed during a lock are held for the whole lock, past 5 seconds, then go in at the caret after the edit, never inside text the edit removed', async () => {
    const { editor, fake, lock, press } = await locked('<p>Hello there</p>', 4)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await lock()
    press('a')
    await vi.advanceTimersByTimeAsync(6000)
    press('b')
    vi.useRealTimers()

    fake.unlock({ edit: room => room.transact(() => ((room.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 5)) })

    await vi.waitFor(() => expect(editor().getText()).toBe('ab there'))
    expect([readOnly(editor()), editor().state.selection.from]).toEqual([false, 3])
  })

  test('keys held through a lock go in where the caret was once the unlock leaves the text as it was', async () => {
    const { editor, fake, lock, press } = await locked()
    await lock()

    ;['a', 'b', 'Backspace', 'c'].forEach(key => press(key))
    await nextTick()
    const whileHeld = editor().getHTML()
    fake.unlock()

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helaclo</p>'))
    expect(whileHeld).toBe('<p>Hello</p>')
  })

  test('a second lock before the unlock, as when a rejoin is locked by the same op, keeps the keys held under the first', async () => {
    const { editor, fake, lock, press } = await locked()
    await lock()
    press('a')
    await lock()
    press('b')

    fake.unlock()

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helablo</p>'))
  })

  test('a lock that comes after the conflict message took the keys held holds the keys pressed then', async () => {
    const { editor, fake, lock, press } = await locked()
    await lock()
    press('x')
    fake.deps.ports.held(new Y.Doc())
    await lock()
    press('y')

    fake.unlock()

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helylo</p>'))
  })

  test('an unlock that says not to replay drops the keys held', async () => {
    const { editor, fake, lock, press } = await locked()
    await lock()
    press('a')

    fake.unlock({ replay: false })
    await wait(10)

    expect([editor().getHTML(), press('b').defaultPrevented]).toEqual(['<p>Hello</p>', false])
  })

  test('a forward Delete typed while held is kept and goes in in order once unlocked', async () => {
    const { editor, fake, lock, press } = await locked()
    await lock()

    ;['a', 'Delete', 'b'].forEach(key => press(key))
    fake.unlock()

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helabo</p>'))
  })

  test('a shortcut pressed while held, such as undo, is refused but the keys typed after it are still kept', async () => {
    const { editor, fake, lock, press } = await locked()
    await lock()

    press('a')
    press('z', { ctrlKey: true })
    press('b')
    fake.unlock()

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Helablo</p>'))
  })

  test.each([['z', { ctrlKey: true }], ['y', { ctrlKey: true }], ['Z', { ctrlKey: true, shiftKey: true }]])('a lock refuses an undo or redo key (%s), which would write the shared text straight past it %o', async (key, modifiers) => {
    const { editor, lock, press } = await locked()
    editor().commands.insertContent('!')
    key === 'z' || press('z', { ctrlKey: true })
    await nextTick()
    const before = editor().getHTML()
    await lock()

    press(key, modifiers)
    await nextTick()

    expect([editor().getHTML(), readOnly(editor())]).toEqual([before, true])
  })

  test('caret keys are refused while locked, so what is kept goes in where it was typed, and work again once unlocked', async () => {
    const { fake, lock, press } = await locked()
    await lock()
    const moves = ['Home', 'End', 'ArrowLeft', 'ArrowUp', 'PageDown'].map(key => press(key).defaultPrevented)

    fake.unlock()
    await nextTick()

    expect([moves, press('Home').defaultPrevented]).toEqual([[true, true, true, true, true], false])
  })

  test('keys held are never typed once the editor is gone, the page\'s keys are held for 2 s, then once no editor is put back on its text they are its own again, and an editor put back later types none of them', async () => {
    const { editor, lock, press, takeOff, putBack, ready } = await onAndOff()
    const view = editor().view
    await lock()
    press('a')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await takeOff()
    await vi.advanceTimersByTimeAsync(1999)
    const before = pressKey('b', {}, document.body).defaultPrevented
    await vi.advanceTimersByTimeAsync(1)
    const after = pressKey('c', {}, document.body).defaultPrevented
    vi.useRealTimers()
    await putBack()
    const back = await ready()
    await wait(10)

    expect([view.state.doc.textContent, before, after, back.getText()]).toEqual(['Hello', true, false, 'Hello'])
  })

  test('while locked, the notice says what typed is kept for, and goes at the unlock', async () => {
    const { wrapper, fake, lock } = await locked()
    await lock()
    const whileHeld = wrapper.find('.cwa-tiptap-held').text()

    fake.unlock()
    await nextTick()

    expect([whileHeld, wrapper.find('.cwa-tiptap-held').exists()]).toEqual([HELD, false])
  })

  test('a held text still reads as read-only once the page takes off the read-only mark it gave the editor', async () => {
    const { editor, lock } = await locked()
    await lock()

    editor().view.dom.removeAttribute('aria-readonly')
    await wait(0)

    expect(readOnly(editor())).toBe(true)
  })

  test('a change from another window still arrives while the text is held', async () => {
    const { editor, lock } = await locked()
    await lock()

    sessions.typeElsewhere(TEXT, 'Elsewhere ')

    await vi.waitFor(() => expect(editor().getHTML()).toBe('<p>Elsewhere Hello</p>'))
  })

  test('once unlocked, typing goes in where the caret was, with no click', async () => {
    const { editor, fake, lock } = await locked()
    await lock()
    fake.unlock()
    await nextTick()

    editor().commands.insertContent('!')

    expect([editor().getHTML(), readOnly(editor())]).toEqual(['<p>Hel!lo</p>', false])
  })

  test('an unlock\'s notice is shown under the text', async () => {
    const { wrapper, fake, lock } = await locked()
    await lock()

    fake.unlock({ edit: sessions.replace('<p>Oh Hello</p>'), notice: 'Restored by Ann' })
    await nextTick()

    expect([wrapper.find('.cwa-tiptap-notice').text(), wrapper.find('.cwa-tiptap-conflict').exists()]).toEqual(['Restored by Ann', false])
  })
})

describe('CwaTipTapEditor taken off the page and put back on the same text', () => {
  test('keys held through a lock, and keys pressed before it is back, go in once each, in order, at the caret, and the editor put back takes the focus', async () => {
    const { lock, press, takeOff, putBack, ready } = await onAndOff()
    await lock()
    ;['a', 'b'].forEach(key => press(key))

    await takeOff()
    const between = pressKey('c', {}, document.body).defaultPrevented
    await putBack()
    const back = await ready()

    await vi.waitFor(() => expect(back.getText()).toBe('Helabclo'))
    expect([between, back.view.hasFocus(), back.state.selection.from]).toEqual([true, true, 7])
  })

  test('keys held while a Keep mine waits for its lock go to the editor put back, once each, in order, at the caret', async () => {
    const { session, press, takeOff, putBack, ready } = await onAndOff()
    session.keeping.value = true
    await nextTick()
    ;['a', 'b'].forEach(key => press(key))

    await takeOff()
    await putBack()
    const back = await ready()

    await vi.waitFor(() => expect(back.getText()).toBe('Helablo'))
  })

  test('keys carried to an editor put back whose hello lets typing in as it is built, before it is ready, go in at the caret once it is', async () => {
    const { lock, press, takeOff, putBack, ready } = await onAndOff()
    await lock()
    ;['a', 'b'].forEach(key => press(key))

    await takeOff()
    pressKey('c', {}, document.body)
    sessions.timing.afterBuild = () => {
      sessions.last().deps.ports.lockInput()
      sessions.last().deps.ports.unlockInput(true)
    }
    await putBack()
    const back = await ready()

    await vi.waitFor(() => expect(back.getText()).toBe('Helabclo'))
    expect([back.view.hasFocus(), back.state.selection.from]).toEqual([true, 7])
  })

  test('keys carried to an editor put back while the op still locks the text go in at its unlock, before the keys pressed in it meanwhile, and a rejoin after keeps the caret after them', async () => {
    const { editor, lock, press, takeOff, putBack, ready } = await onAndOff()
    await lock()
    press('a')

    await takeOff()
    pressKey('b', {}, document.body)
    sessions.timing.beforeBuild = () => sessions.last().lock()
    await putBack()
    const back = await ready()
    await vi.waitFor(() => expect(back.view.hasFocus()).toBe(true))
    pressKey('c', {}, back.view.dom)
    await wait(10)
    const whileLocked = back.getText()
    sessions.last().unlock()

    await vi.waitFor(() => expect(back.getText()).toBe('Helabclo'))
    sessions.last().drop()
    await vi.waitFor(() => expect([editor() !== back, isShared(editor())]).toEqual([true, true]))
    await wait(10)

    expect([whileLocked, editor().state.selection.from]).toEqual(['Hello', 7])
  })

  const MOVES = {
    'a click': (other: HTMLElement) => other.dispatchEvent(new Event('pointerdown', { bubbles: true })),
    'Tab': () => pressKey('Tab', {}, document.body),
    'F6': () => pressKey('F6', {}, document.body),
  }

  for (const [moved, move] of Object.entries(MOVES)) for (const relocked of [false, true]) {
    test(`with the focus moved by ${moved} to another field meanwhile, the editor put back${relocked ? ' while the op still locks the text' : ''} leaves the focus there and still types the keys held for it, but none typed in that field`, async () => {
      const { lock, press, takeOff, putBack, ready } = await onAndOff()
      await lock()
      ;['a', 'b'].forEach(key => press(key))

      await takeOff()
      const other = document.body.appendChild(document.createElement('input'))
      move(other)
      other.focus()
      const inOther = pressKey('x', {}, other).defaultPrevented
      relocked && (sessions.timing.beforeBuild = () => sessions.last().lock())
      await putBack()
      const back = await ready()
      await wait(10)
      const whileLocked = back.getText()
      relocked && sessions.last().unlock()

      await vi.waitFor(() => expect(back.getText()).toBe('Helablo'))
      expect([inOther, document.activeElement === other, back.view.hasFocus(), whileLocked]).toEqual([false, true, false, relocked ? 'Hello' : 'Helablo'])
    })
  }

  test('the page moving the focus to a button while the editor is gone, as a bar does with a focus it finds empty, takes neither the keys pressed then nor the focus: the editor put back types them at the caret and takes the focus back', async () => {
    const { lock, press, takeOff, putBack, ready } = await onAndOff()
    await lock()
    press('a')

    await takeOff()
    const bar = document.body.appendChild(document.createElement('button'))
    bar.focus()
    const onBar = pressKey('b', {}, bar).defaultPrevented
    await putBack()
    const back = await ready()

    await vi.waitFor(() => expect(back.getText()).toBe('Helablo'))
    expect([onBar, back.view.hasFocus(), back.state.selection.from]).toEqual([true, true, 6])
  })

  for (const when of ['while the editor is gone', 'after the editor is put back, before its join is built']) {
    test(`keys pressed on the bar's button holding the focus ${when}, the arrows, Enter, Space and Escape among them, are all kept from it, and those that type go into the text put back once each, in order, at the caret`, async () => {
      const { lock, takeOff, putBack, ready } = await onAndOff()
      await lock()

      await takeOff()
      const bar = document.body.appendChild(document.createElement('button'))
      bar.focus()
      const later = when.includes('put back')
      later && (sessions.timing.joinMs = 100)
      later && await putBack()
      const kept = ['ArrowDown', 'a', 'b', 'Enter', ' ', 'Escape', 'ArrowDown', 'c'].map(key => pressKey(key, {}, bar).defaultPrevented)
      later || await putBack()
      const back = await ready()

      await vi.waitFor(() => expect(back.getHTML()).toBe('<p>Helab</p><p> clo</p>'))
      expect([kept, back.view.hasFocus()]).toEqual([kept.map(() => true), true])
    })
  }

  test('a click into another field after the editor is put back but before its join is built leaves the focus there, and the keys held still go in', async () => {
    const { lock, press, takeOff, putBack, ready } = await onAndOff()
    await lock()
    press('a')

    await takeOff()
    sessions.timing.joinMs = 50
    await putBack()
    const other = document.body.appendChild(document.createElement('input'))
    other.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    other.focus()
    const back = await ready()

    await vi.waitFor(() => expect(back.getText()).toBe('Helalo'))
    expect([document.activeElement === other, back.view.hasFocus()]).toEqual([true, false])
  })

  test('a click into the editor put back, before its join is built, keeps the focus and the caret there through the join, lets Escape through to the page, and the keys carried and those typed after the click go in once each, in order, at the click', async () => {
    const { lock, press, takeOff, putBack, ready, editor } = await onAndOff()
    await lock()
    press('a')

    await takeOff()
    sessions.timing.joinMs = 100
    await putBack()
    await vi.waitFor(() => expect(editor()?.isInitialized).toBe(true))
    const alone = editor()
    alone.view.dom.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    alone.commands.setTextSelection(2)
    alone.view.focus()
    ;['b', 'c'].forEach(key => pressKey(key, {}, alone.view.dom))
    const before = [isShared(alone), alone.getText(), pressKey('Escape', {}, alone.view.dom).defaultPrevented]
    const back = await ready()

    await vi.waitFor(() => expect(back.getText()).toBe('Habcello'))
    expect([...before, back.view.hasFocus(), back.state.selection.from]).toEqual([false, 'Hello', false, true, 5])
  })

  for (const typed of ['carried to it', 'typed into it after a click']) {
    test(`made read-only before the join of the editor put back, with keys ${typed}, it stays on its text until it is joined, where those keys go in once each at the caret, then leaves it`, async () => {
      const { model, lock, press, takeOff, putBack, editor } = await onAndOff()
      await lock()
      const carriedKeys = typed.startsWith('carried')
      carriedKeys && press('a')
      await takeOff()
      sessions.timing.joinMs = 100
      await putBack()
      await vi.waitFor(() => expect(editor()?.isInitialized).toBe(true))
      const alone = editor()
      carriedKeys || alone.view.dom.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      carriedKeys || alone.commands.setTextSelection(4)
      carriedKeys || alone.view.focus()
      carriedKeys || pressKey('a', {}, alone.view.dom)
      const join = sessions.last().joins.at(-1)!
      model.readOnly.value = true
      await wait(10)
      const whileJoining = join.ended

      await vi.waitFor(() => expect(join.endedBy).toBe('alone'))

      expect([whileJoining, sessions.text(TEXT), editor().isEditable]).toEqual([false, 'Helalo', false])
    })
  }

  test('an editor put back whose join takes it past 2 s from being taken off still types the keys pressed until it is ready, and takes the focus', async () => {
    const { lock, press, takeOff, putBack, ready } = await onAndOff()
    await lock()
    press('a')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await takeOff()
    sessions.timing.joinMs = 2500
    await vi.advanceTimersByTimeAsync(400)
    await putBack()
    await vi.advanceTimersByTimeAsync(1900)
    const late = pressKey('b', {}, document.activeElement ?? document.body).defaultPrevented
    await vi.advanceTimersByTimeAsync(1000)
    vi.useRealTimers()
    const back = await ready()

    await vi.waitFor(() => expect(back.getText()).toBe('Helablo'))
    expect([late, back.view.hasFocus(), back.state.selection.from]).toEqual([true, true, 6])
  })

  const AGAIN = {
    'its join is built': () => sessions.timing.joinMs = 50,
    'its editor on the join is ready': (shown: Ref<boolean>) => sessions.timing.beforeBuild = () => shown.value = false,
    'the op still locking the text is unlocked': () => sessions.timing.beforeBuild = () => sessions.last().lock(),
  }

  for (const [again, before] of Object.entries(AGAIN)) {
    test(`put back, then taken off again before ${again}, the editor put back once more types the keys carried once each, in order, at the caret`, async () => {
      const { lock, press, shown, takeOff, putBack, ready } = await onAndOff()
      await lock()
      ;['a', 'b'].forEach(key => press(key))
      await takeOff()
      pressKey('c', {}, document.body)

      before(shown)
      await putBack()
      again.includes('unlocked') && await ready()
      await wait(10)
      await takeOff()
      sessions.timing.joinMs = 0
      sessions.timing.beforeBuild = undefined
      await putBack()
      const back = await ready()

      await vi.waitFor(() => expect(back.getText()).toBe('Helabclo'))
      expect([back.view.hasFocus(), back.state.selection.from]).toEqual([true, 7])
    })
  }

  test('an editor that had no focus and held no keys holds none of the page\'s keys once it is gone', async () => {
    const { editor, takeOff } = await onAndOff()
    editor().view.dom.blur()

    await takeOff()

    expect(pressKey('c', {}, document.body).defaultPrevented).toBe(false)
  })
})

describe('CwaTipTapEditor mounted, before its first join is built', () => {
  async function beforeJoin(props: Record<string, unknown> = {}) {
    const model = resourceModel('<p>Hello</p>')
    sessions.seeds[TEXT] = '<p>Hello</p>'
    current.cwa = pageOf(events, () => model.stored.value).cwa
    sessions.timing.joinMs = 100
    const wrapper = mount(CwaTipTapEditor, { props: { model: model.field as any, iri: LIVE, field: 'html', ...props }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(editorOf(wrapper)?.isInitialized).toBe(true))
    return { wrapper, model, editor: () => editorOf(wrapper)! }
  }

  test('a click into it puts the focus and the caret in it, read-only, and keys typed then, after a move it holds back, go in once each at that caret once it is joined, with the focus kept and nothing written through the model meanwhile', async () => {
    const { model, editor } = await beforeJoin()
    const first = editor()
    first.commands.setTextSelection(4)
    first.view.focus()
    const clicked = [first.view.hasFocus(), first.isEditable, readOnly(first), isShared(first)]
    ;['End', 'a', 'b'].forEach(key => pressKey(key, {}, first.view.dom))
    const typedBefore = first.getText()

    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await vi.waitFor(() => expect(editor().getText()).toBe('Helablo'))

    expect([clicked, typedBefore, editor().view.hasFocus(), editor().state.selection.from, model.writes, sessions.text(TEXT)]).toEqual([[true, true, true, false], 'Hello', true, 6, [], 'Helablo'])
  })

  test('it shows no formatting menus, whose commands its lock would drop, until it is joined, and then shows them', async () => {
    const { wrapper, editor } = await beforeJoin()
    const menus = () => editor().state.plugins.map(plugin => (plugin as unknown as { key: string }).key.replace(/\$.*/, '')).filter(key => /^(bubbleMenu|floatingMenu)$/.test(key)).sort()
    editor().commands.setTextSelection({ from: 1, to: 6 })
    editor().view.focus()
    await nextTick()
    const before = [wrapper.findComponent(BubbleMenu).exists(), menus()]

    await vi.waitFor(() => expect(isShared(editor())).toBe(true))
    await nextTick()

    expect([before, wrapper.findComponent(BubbleMenu).exists(), menus()]).toEqual([[false, []], true, ['bubbleMenu', 'floatingMenu']])
  })

  const DESELECTED = {
    'with the focus kept': () => {},
    'with the focus moved off it': (alone: Editor) => alone.view.dom.blur(),
    'greeted as it joins': () => sessions.timing.helloMs = 20,
  }

  for (const [how, before] of Object.entries(DESELECTED)) {
    test(`deselected ${how}, with keys typed into it before its join, it goes read-only but stays on its text until it is joined, where those keys go in once each at the caret, then leaves it`, async () => {
      const { wrapper, editor } = await beforeJoin()
      const first = editor()
      first.commands.setTextSelection(4)
      first.view.focus()
      ;['a', 'b'].forEach(key => pressKey(key, {}, first.view.dom))
      const join = sessions.last().joins.at(-1)!
      before(first)
      await wrapper.setProps({ disabled: true })
      await wait(10)
      const whileJoining = [join.ended, editor().isEditable]

      await vi.waitFor(() => expect(join.endedBy).toBe('alone'))

      expect([whileJoining, sessions.text(TEXT), editor().isEditable, isShared(editor())]).toEqual([[false, false], 'Helablo', false, false])
    })
  }

  test('signed out after it is deselected with keys typed into it before its join, it leaves its text, and signed in again it doesn\'t join while deselected', async () => {
    const { wrapper } = await beforeJoin()
    editorOf(wrapper)!.view.focus()
    pressKey('a', {}, editorOf(wrapper)!.view.dom)
    await wrapper.setProps({ disabled: true })
    const joins = sessions.last().joins

    events.tell('cwa:auth:signed-out', undefined)
    await wait(10)
    events.tell('cwa:auth:signed-in', { user: {} as never, method: 'password' })
    await wait(150)

    expect([joins.length, joins.at(-1)!.ended, sessions.text(TEXT)]).toEqual([1, true, 'Hello'])
  })

  test('deselected with no keys typed into it before its join, it leaves its text at once', async () => {
    const { wrapper } = await beforeJoin()
    const join = sessions.last().joins.at(-1)!
    await wrapper.setProps({ disabled: true })
    await wait(10)

    expect([join.endedBy, sessions.text(TEXT)]).toEqual(['alone', 'Hello'])
  })

  test('disabled, it can\'t take the focus, isn\'t shown read-only and holds no keys', async () => {
    const { editor } = await beforeJoin({ disabled: true })
    editor().view.focus()

    expect([editor().view.hasFocus(), editor().isEditable, readOnly(editor()), editor().view.dom.getAttribute('role'), pressKey('a', {}, document.body).defaultPrevented]).toEqual([false, false, false, 'presentation', false])
  })
})

describe('CwaTipTapEditor deselected while an operation locks its text', () => {
  test('goes read-only at once but stays on its text until the unlock, where the keys held go into the text and the notice shows, then leaves it', async () => {
    const { wrapper, editor, fake, lock, press } = await locked()
    const first = fake.current()!
    await lock()
    ;['a', 'b'].forEach(key => press(key))
    await wrapper.setProps({ disabled: true })
    await wait(10)
    const whileHeld = [first.ended, editor().isEditable]

    fake.unlock({ notice: 'Deleted by Ann' })
    await vi.waitFor(() => expect(first.endedBy).toBe('alone'))
    await nextTick()

    expect([whileHeld, sessions.text(TEXT), wrapper.find('.cwa-tiptap-notice').text(), editor().isEditable, isShared(editor())]).toEqual([[false, false], 'Helablo', 'Deleted by Ann', false, false])
  })

  test('with a conflict shown at the unlock stays on its text until the conflict is closed', async () => {
    const { wrapper, fake, lock } = await locked()
    const first = fake.current()!
    await lock()
    await wrapper.setProps({ disabled: true })

    fake.unlock({ conflict: () => ({ text: 'Hello mine' }) })
    await wait(10)
    const whileShown = first.ended
    fake.session.conflict.value = undefined
    await vi.waitFor(() => expect(first.endedBy).toBe('alone'))

    expect(whileShown).toBe(false)
  })

  test('while a Keep mine chosen there runs, stays on its text, and leaves once it is answered', async () => {
    const { wrapper, fake, lock } = await locked()
    const first = fake.current()!
    await lock()
    await wrapper.setProps({ disabled: true })
    fake.unlock({ conflict: () => ({ text: 'Hello mine' }) })
    await wait(10)

    fake.session.keeping.value = true
    fake.session.conflict.value = undefined
    await wait(10)
    const whileKeeping = first.ended
    fake.session.keeping.value = false
    await vi.waitFor(() => expect(first.endedBy).toBe('alone'))

    expect(whileKeeping).toBe(false)
  })

  test('selected again before the unlock stays on its text, editable, and types the keys held once', async () => {
    const { wrapper, editor, fake, lock, press } = await locked()
    const first = fake.current()!
    await lock()
    press('a')
    await wrapper.setProps({ disabled: true })
    await wait(10)
    await wrapper.setProps({ disabled: false })

    fake.unlock()
    await wait(10)

    expect([first.ended, editor().isEditable, sessions.text(TEXT)]).toEqual([false, true, 'Helalo'])
  })

  test('deselected once its hello let typing in, with no lock, leaves its text at once', async () => {
    sessions.timing.helloMs = 20
    const { wrapper, fake } = await locked()
    const first = fake.current()!
    await wait(60)

    await wrapper.setProps({ disabled: true })
    await wait(10)

    expect(first.endedBy).toBe('alone')
  })

  test('deselected with no lock leaves its text at once', async () => {
    const { wrapper, fake } = await locked()
    const first = fake.current()!

    await wrapper.setProps({ disabled: true })

    expect(first.endedBy).toBe('alone')
  })
})

describe('CwaTipTapEditor: undo across an operation', () => {
  test('undo never reaches back past an unlock', async () => {
    const { editor, fake, lock } = await locked()
    editor().commands.insertContentAt(6, ' mine')
    await lock()
    sessions.typeElsewhere(TEXT, ', theirs', 10)

    fake.unlock()
    await vi.waitFor(() => expect(editor().getText()).toBe('Hello mine, theirs'))
    editor().commands.undo()

    expect(editor().getText()).toBe('Hello mine, theirs')
  })

  test('undo never reaches back past a rejoin', async () => {
    const { editor, fake } = await locked()
    editor().commands.insertContentAt(6, ' mine')
    const before = editor()

    fake.drop()
    await vi.waitFor(() => expect(editor()).not.toBe(before))
    editor().commands.undo()

    expect([editor().getText(), sessions.text(TEXT)]).toEqual(['Hello mine', 'Hello mine'])
  })
})

describe('CwaTipTapEditor rebuilt on a new join', () => {
  const settled = async () => {
    await wait(5)
    await flushPromises()
  }

  test('a rejoin never shows the stored HTML, nor an empty text, on the way', async () => {
    const { editor, fake, model } = await locked('<p>Hello</p>')
    model.stored.value = '<p>Stored long ago</p>'
    await nextTick()
    const before = editor()
    const seen = new Set<string>()
    const look = () => document.querySelectorAll('.ProseMirror').forEach(text => seen.add(text.textContent ?? ''))
    const watcher = new MutationObserver(look)
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true })
    look()
    sessions.timing.joinMs = 50

    sessions.typeElsewhere(TEXT, ' there', 5)
    fake.drop()
    await vi.waitFor(() => expect(editor()).not.toBe(before))
    await settled()
    watcher.disconnect()

    expect([...seen].sort()).toEqual(['Hello', 'Hello there'])
  })

  const rejoined = async (editor: () => Editor, fake: ReturnType<typeof sessions.last>, away: (fresh: Y.Doc, old: Y.Doc) => void) => {
    const before = editor()
    sessions.timing.joinMs = 30
    fake.drop()
    away(fake.joins.at(-1)!.doc, fake.joins.at(-2)!.doc)
    await vi.waitFor(() => expect(editor()).not.toBe(before))
    await settled()
    await wait(5)
  }

  test('words others typed before the selection while the server was away leave it on the same words after the rejoin', async () => {
    const { editor, fake } = await locked('<p>Hello there</p>')
    editor().commands.setTextSelection({ from: 7, to: 12 })

    await rejoined(editor, fake, () => sessions.typeElsewhere(TEXT, 'Oh ', 0))

    expect([editor().state.selection.from, editor().state.selection.to, editor().state.doc.textBetween(editor().state.selection.from, editor().state.selection.to), editor().view.hasFocus()]).toEqual([10, 15, 'there', true])
  })

  test('the caret after words this window typed while the server was away, merged into the new join, stays after them, with others\' words before', async () => {
    const { editor, fake } = await locked('<p>Hello there</p>', 6)

    await rejoined(editor, fake, (fresh, old) => {
      editor().commands.insertContent(' mine')
      sessions.typeElsewhere(TEXT, 'Oh ', 0)
      sessions.timing.beforeBuild = () => Y.applyUpdate(fresh, Y.encodeStateAsUpdate(old, Y.encodeStateVector(fresh)))
    })
    editor().commands.insertContent('!')

    expect([editor().getText(), editor().state.selection.from]).toEqual(['Oh Hello mine! there', 15])
  })

  test('a key typed as the editor rebuilt on a new join takes the focus, before it is ready, stays before the caret, so the next key goes after it', async () => {
    const { editor, fake } = await locked('<p>Hello there</p>', 6)
    const before = editor()
    const typeOnFocus = (event: FocusEvent) => {
      if (editor() !== before && editor().view.dom.contains(event.target as Node)) {
        document.removeEventListener('focusin', typeOnFocus)
        editor().commands.insertContent('a')
      }
    }

    await rejoined(editor, fake, () => document.addEventListener('focusin', typeOnFocus))
    editor().commands.insertContent('b')

    expect([editor().getText(), editor().state.selection.from]).toEqual(['Helloab there', 8])
  })

  test('keys held through a lock across a rejoin go in, in order, after the letter the caret was after', async () => {
    const { editor, fake, lock, press } = await locked('<p>Hello there</p>', 6)
    await lock()
    ;['a', 'b'].forEach(key => press(key))

    await rejoined(editor, fake, () => sessions.typeElsewhere(TEXT, 'Oh ', 0))
    fake.unlock()

    await vi.waitFor(() => expect(editor().getText()).toBe('Oh Helloab there'))
    expect(editor().state.selection.from).toBe(11)
  })

  test('keys held through a lock across a rejoin whose unlock comes as the editor is rebuilt go in, in order, once each, after the letter the caret was after, in the room too', async () => {
    const { editor, fake, lock, press } = await locked('<p>Hello there</p>', 6)
    await lock()
    ;['a', 'b'].forEach(key => press(key))
    sessions.timing.afterBuild = () => fake.unlock()

    await rejoined(editor, fake, () => sessions.typeElsewhere(TEXT, 'Oh ', 0))

    await vi.waitFor(() => expect([editor().getText(), sessions.text(TEXT)]).toEqual(['Oh Helloab there', 'Oh Helloab there']))
    expect(editor().state.selection.from).toBe(11)
  })

  test('a key pressed through a lock with the focus on the page, once a rebuild that took the focus is ready, is the page\'s own', async () => {
    const { editor, fake, lock } = await locked('<p>Hello there</p>', 6)
    await rejoined(editor, fake, () => {})
    editor().view.dom.blur()
    await lock()

    const pressed = pressKey('a', {}, document.body)
    fake.unlock()
    await wait(20)

    expect([pressed.defaultPrevented, editor().getText(), sessions.text(TEXT)]).toEqual([false, 'Hello there', 'Hello there'])
  })

  test('keys held through a lock long after a rebuild that could not take the focus back go in at the caret placed since', async () => {
    const { editor, fake, lock, press } = await locked('<p>Hello there</p>', 6)
    const bar = document.body.appendChild(document.createElement('button'))
    sessions.timing.afterBuild = () => bar.focus()

    await rejoined(editor, fake, () => {})
    editor().commands.setTextSelection(3)
    editor().view.focus()
    await lock()
    ;['a', 'b'].forEach(key => press(key))
    fake.unlock()

    await vi.waitFor(() => expect([editor().getText(), sessions.text(TEXT)]).toEqual(['Heabllo there', 'Heabllo there']))
  })

  test('a rejoin with nothing changed leaves the selection as it was', async () => {
    const { editor, fake } = await locked('<p>Hello there</p>')
    editor().commands.setTextSelection({ from: 3, to: 9 })

    await rejoined(editor, fake, () => {})

    expect([editor().state.selection.from, editor().state.selection.to]).toEqual([3, 9])
  })

  test('a rejoin on a text whose words under the caret are gone puts the caret back at the same place in the text', async () => {
    const { editor, fake } = await locked('<p>Hello there</p>', 6)

    await rejoined(editor, fake, fresh => sessions.replace('<p>Brand new words</p>')(fresh))

    expect([editor().getText(), editor().state.selection.from]).toEqual(['Brand new words', 6])
  })

  test('a selection with one end in words now gone is put back at the same place in the text, both ends', async () => {
    const { editor, fake } = await locked('<p>Hello</p><p>there</p>')
    editor().commands.setTextSelection({ from: 3, to: 11 })

    await rejoined(editor, fake, fresh => fresh.getXmlFragment('default').delete(1, 1))

    expect([editor().getText(), editor().state.selection.from, editor().state.selection.to]).toEqual(['Hello', 3, 6])
  })

  test('a link popover open over the selection stays open across a rebuild, and applies to the same words', async () => {
    const { editor, wrapper, fake } = await locked('<p>Hello there</p>')
    editor().commands.setTextSelection({ from: 7, to: 12 })
    editor().view.focus()
    await wrapper.getComponent(BubbleMenu).findAll('button').find(button => button.text() === 'Link')!.trigger('click')
    await settled()
    const before = editor()

    fake.drop()
    await vi.waitFor(() => expect(editor()).not.toBe(before))
    await settled()
    const open = wrapper.findComponent(CwaUiLinkPopover).exists() && wrapper.getComponent(CwaUiLinkPopover).props('open')
    wrapper.getComponent(CwaUiLinkPopover).vm.$emit('apply', { href: '/b', newTab: false })
    await settled()

    expect([open, editor().getHTML()]).toEqual([true, '<p>Hello <a href="/b">there</a></p>'])
  })
})

describe('CwaTipTapEditor: the conflict message', () => {
  const conflictOf = (copyOnly = false) => (_: unknown, copy: Y.Doc) => ({ text: sessions.last().deps.ports.held(copy).text, notice: 'Restored by Ann', copyOnly })

  test('keys held during the lock are in the conflict message\'s text, at the caret', async () => {
    const { editor, fake, lock, press } = await locked('<p>Hello</p>', 6)
    editor().commands.insertContentAt(6, ' mine')
    await lock()
    sessions.typeElsewhere(TEXT, 'Oh ', 0)
    press('x')
    press('y')

    let text: string | undefined
    fake.unlock({ edit: sessions.replace('<p>Theirs</p>'), conflict: (join, copy) => ({ text: text = fake.deps.ports.held(copy).text }) })

    expect(text).toBe('Oh Hello minexy')
    expect(editor().getText()).toBe('Theirs')
  })

  test('the conflict message\'s words hold the keys held during the lock, so Keep mine puts them back, and its text is read from those words', async () => {
    const { fake, lock, press } = await locked('<p>Hello</p>', 6)
    await lock()
    press('x')
    press('y')
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(fake.current()!.doc))

    const { text, words, typed } = fake.deps.ports.held(copy)

    expect([text, sessions.textOf(words), sessions.textOf(copy), typed]).toEqual(['Helloxy', 'Helloxy', 'Hello', true])
  })

  test('keys the conflict message took are never typed in later, also once the message is closed before the window\'s hello', async () => {
    const { editor, fake, lock, press } = await locked('<p>Hello</p>', 6)
    await lock()
    press('x')
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(fake.current()!.doc))
    fake.deps.ports.held(copy)

    fake.deps.ports.unlockInput(true)
    await nextTick()

    expect(editor().getText()).toBe('Hello')
  })

  test('a message with no Keep mine offers Use theirs and Copy, and Use theirs closes it and makes the text editable again', async () => {
    const { editor, fake, session, buttons, wrapper } = await locked('<p>Hello</p>', 6)
    await fake.lock()
    session.conflict.value = { text: 'Hello mine', keepless: true }
    fake.unlock()
    await wait(10)
    const offered = buttons()
    const whileOpen = [editor().isEditable, readOnly(editor())]
    vi.mocked(session.useTheirs).mockImplementation(() => {
      session.conflict.value = undefined
    })

    await wrapper.findAll('.cwa-tiptap-conflict-button').find(button => button.text() === 'Use theirs')!.trigger('click')
    await wait(10)

    expect([offered, whileOpen, buttons(), editor().isEditable, readOnly(editor())]).toEqual([['Use theirs', 'Copy'], [false, true], [], true, false])
  })

  test.each([['Use theirs', 'useTheirs'], ['Keep mine, at its unlock', 'keepMine']] as const)('keys held for a hello that comes while a conflict message is open are kept, and go in once after %s', async (_, call) => {
    const { editor, wrapper, fake, session, press } = await locked('<p>Hello</p>', 6)
    fake.deps.ports.lockInput()
    press('x')
    press('y')
    session.conflict.value = { text: 'Hello mine' }
    await nextTick()
    fake.deps.ports.unlockInput(true)
    await nextTick()
    const whileOpen = editor().getText()
    vi.mocked(session[call]).mockImplementation(async () => {
      call === 'keepMine' && (session.keeping.value = true)
      session.conflict.value = undefined
    })

    await wrapper.findAll('.cwa-tiptap-conflict-button')[call === 'keepMine' ? 0 : 1]!.trigger('click')
    await wait(10)
    const beforeUnlock = editor().getText()
    if (call === 'keepMine') {
      await fake.lock()
      fake.unlock()
      session.keeping.value = false
    }
    await wait(10)
    fake.deps.ports.unlockInput(true)
    await wait(10)

    expect([whileOpen, beforeUnlock, editor().getText()]).toEqual(['Hello', call === 'keepMine' ? 'Hello' : 'Helloxy', 'Helloxy'])
  })

  test.each([['as it closes', false], ['at the next unlock', true]])('keys held for a hello that comes while a conflict message is open are dropped, never typed into another text, %s, when the field moves to it before the message closes', async (_, unlocks) => {
    const other = '/component/html_contents/2'
    sessions.seeds[`${other}#html`] = '<p>Other</p>'
    const { editor, wrapper, fake, session, press } = await locked('<p>Hello</p>', 6)
    fake.deps.ports.lockInput()
    press('x')
    press('y')
    session.conflict.value = { text: 'Hello mine' }
    await nextTick()
    fake.deps.ports.unlockInput(true)
    await nextTick()

    await wrapper.setProps({ iri: other })
    await vi.waitFor(() => expect(sessions.text(`${other}#html`)).toBe('Other'))
    session.conflict.value = undefined
    await wait(10)
    unlocks && fake.deps.ports.unlockInput(true)
    await wait(10)

    expect([editor().getText(), sessions.text(`${other}#html`), sessions.text(TEXT)]).toEqual(['Other', 'Other', 'Hello'])
  })

  test('with no keys held, the conflict message\'s text is the copy\'s own', async () => {
    const { fake, lock } = await locked('<p>Hello</p>', 6)
    await lock()
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(fake.current()!.doc))

    expect(fake.deps.ports.held(copy)).toEqual({ text: 'Hello', words: copy, typed: false })
  })

  test('keys held that leave the text as it was type nothing', async () => {
    const { fake, lock, press } = await locked('<p>Hello</p>', 6)
    await lock()
    press('x')
    press('Backspace')
    const copy = new Y.Doc()
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(fake.current()!.doc))

    const { text, typed } = fake.deps.ports.held(copy)

    expect([text, typed]).toEqual(['Hello', false])
  })

  test('shows with the module\'s buttons, read-only, and holds no keys typed after', async () => {
    const { editor, wrapper, fake, lock, buttons, press } = await locked()
    await lock()

    fake.unlock({ edit: sessions.replace('<p>Theirs</p>'), conflict: conflictOf() })
    await nextTick()
    press('q')
    await nextTick()

    expect([wrapper.find('.cwa-tiptap-conflict-text').text(), buttons(), readOnly(editor()), editor().getText()]).toEqual(['This text was changed (Restored by Ann) before your last edits were saved.', ['Keep mine', 'Use theirs', 'Copy'], true, 'Theirs'])
  })

  test.each([
    ['at an op\'s unlock', false],
    ['by the session with no lock, as for keys held through a Delete', true],
  ])('shown %s, it leaves the text not editable until it is closed, so no key pressed meanwhile seems taken, while others\' typing still shows', async (_, alone) => {
    const { editor, wrapper, fake, session, lock } = await locked()
    if (alone) {
      session.conflict.value = { text: 'Hello mine', notice: 'Deleted by Ann' }
    }
    else {
      await lock()
      fake.unlock({ edit: sessions.replace('<p>Theirs</p>'), conflict: conflictOf() })
    }
    await nextTick()
    const shown = [editor().isEditable, editor().view.dom.getAttribute('contenteditable')]
    sessions.typeElsewhere(TEXT, 'Oh ', 0)
    await nextTick()
    const theirs = editor().getText()

    session.conflict.value = undefined
    await nextTick()

    expect([shown, theirs, wrapper.find('.cwa-tiptap-conflict').exists(), editor().isEditable]).toEqual([[false, 'false'], alone ? 'Oh Hello' : 'Oh Theirs', false, true])
  })

  test('while it is open the text is still a textbox, read-only, with no accessibility faults, and the focus the text had is on the message', async () => {
    const { editor, wrapper, fake, lock } = await locked()
    await lock()

    fake.unlock({ edit: sessions.replace('<p>Theirs</p>'), conflict: conflictOf() })
    await nextTick()
    await nextTick()

    expect([editor().view.dom.getAttribute('role'), readOnly(editor()), document.activeElement === wrapper.find('.cwa-tiptap-conflict').element]).toEqual(['textbox', true, true])
    expect(await axe(document.body)).toHaveNoViolations()
  })

  test('opened while the focus is in another field, it leaves the focus there', async () => {
    const { editor, wrapper, session } = await locked()
    const other = document.body.appendChild(document.createElement('input'))
    other.focus()

    session.conflict.value = { text: 'Hello mine' }
    await nextTick()
    await nextTick()

    expect([document.activeElement === other, editor().isEditable, wrapper.find('.cwa-tiptap-conflict').exists()]).toEqual([true, false, true])
  })

  test.each([['Keep mine', 'keepMine', 0], ['Use theirs', 'useTheirs', 1]] as const)('closed by %s, after it took the text\'s focus, it gives the focus back to the text at its caret, moved by the typing shown meanwhile, so keys pressed straight after go in there', async (_, call, index) => {
    const { editor, wrapper, fake, session, lock } = await locked()
    await lock()
    fake.unlock({ conflict: conflictOf() })
    await nextTick()
    await nextTick()
    const took = document.activeElement === wrapper.find('.cwa-tiptap-conflict').element
    sessions.typeElsewhere(TEXT, 'Oh ', 0)
    vi.mocked(session[call]).mockImplementation(async () => {
      session.conflict.value = undefined
    })

    await wrapper.findAll('.cwa-tiptap-conflict-button')[index]!.trigger('click')
    await nextTick()

    expect([took, editor().view.hasFocus(), editor().state.selection.from, editor().getText()]).toEqual([true, true, 7, 'Oh Hello'])
  })

  test.each([
    ['moved to another field while it is open', true],
    ['in another field when it opened, and then left', false],
  ])('closed with the focus %s, it leaves the focus where it is', async (_, took) => {
    const { editor, wrapper, fake, session, lock } = await locked()
    const other = document.body.appendChild(document.createElement('input'))
    took || other.focus()
    await lock()
    fake.unlock({ conflict: conflictOf() })
    await nextTick()
    await nextTick()
    took ? other.focus() : other.blur()
    const focused = document.activeElement

    session.conflict.value = undefined
    await nextTick()

    expect([focused === (took ? other : document.body), document.activeElement === focused, editor().view.hasFocus(), wrapper.find('.cwa-tiptap-conflict').exists()]).toEqual([true, true, false, false])
  })

  test.each([[0, 'keepMine'], [1, 'useTheirs'], [2, 'copy']] as const)('button %i calls the session\'s %s', async (index, call) => {
    const { wrapper, fake, session, lock } = await locked()
    await lock()
    fake.unlock({ conflict: conflictOf() })
    await nextTick()

    await wrapper.findAll('.cwa-tiptap-conflict-button')[index]!.trigger('click')

    expect(session[call]).toHaveBeenCalledOnce()
  })

  test('once the session closes it, the text is editable again', async () => {
    const { editor, wrapper, fake, session, lock } = await locked()
    await lock()
    fake.unlock({ conflict: conflictOf() })
    await nextTick()

    session.conflict.value = undefined
    await nextTick()

    expect([wrapper.find('.cwa-tiptap-conflict').exists(), readOnly(editor()), editor().isEditable]).toEqual([false, false, true])
  })

  test('Copy only, when the message offers nothing else', async () => {
    const { fake, lock, buttons } = await locked()
    await lock()

    fake.unlock({ conflict: conflictOf(true) })
    await nextTick()

    expect(buttons()).toEqual(['Copy'])
  })

  test('Use theirs and Copy only, when the window\'s own words can\'t all go in', async () => {
    const { session, buttons } = await locked()
    session.conflict.value = { text: 'Hello mine', notice: 'Deleted by Ann', keepless: true }
    await nextTick()

    expect(buttons()).toEqual(['Use theirs', 'Copy'])
  })
})

describe('CwaTipTapEditor: a text gone or out of reach', () => {
  test('a text whose component was deleted is read-only, with its notice', async () => {
    const { editor, wrapper, session } = await locked()

    session.notice.value = 'Deleted by Ann'
    session.gone.value = true
    await nextTick()

    expect([editor().isEditable, wrapper.find('.cwa-tiptap-held').text()]).toEqual([false, 'Deleted by Ann'])
  })

  test('a text whose server can\'t be reached is read-only and says so, with Reload', async () => {
    const { editor, wrapper, session } = await locked()

    session.unreachable.value = true
    await nextTick()

    expect([readOnly(editor()), wrapper.find('.cwa-tiptap-held').text().replace(/\s+/g, ' ')]).toEqual([true, 'The server for this text can\'t be reached. Reload'])
  })

  test('the session\'s ladder shows a loader, then says it is waiting for the server', async () => {
    const { wrapper, session } = await locked()
    const shown = () => [wrapper.find('.cwa-tiptap-loader').exists(), wrapper.find('.cwa-tiptap-waiting').exists() ? wrapper.find('.cwa-tiptap-waiting').text() : undefined]
    const before = shown()

    session.ladder.value = 'loading'
    await nextTick()
    const loading = shown()
    session.ladder.value = 'waiting'
    await nextTick()

    expect([before, loading, shown()]).toEqual([[false, undefined], [true, ''], [true, 'Waiting for the server…']])
  })
})

describe('Keep mine on keys held through someone else\'s Delete', () => {
  const firstText = (room: Y.Doc) => (room.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
  const type = (editor: () => Editor, text: string) => [...text].map((key) => {
    const event = pressKey(key, {}, document.activeElement!)
    event.defaultPrevented || editor().commands.insertContent(key)
    return event.defaultPrevented
  })

  async function kept() {
    const field = await locked('<p>Intro below it. bravo1</p><p>alpha1</p>', 23)
    const { wrapper, fake, session, lock, press } = field
    await lock()
    ;['x', 'y'].forEach(key => press(key))
    fake.unlock({
      edit: room => firstText(room).delete(15, 7),
      conflict: (on) => {
        const copy = new Y.Doc()
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(on.doc))
        return { text: fake.deps.ports.held(copy).text, notice: 'Deleted by Ann' }
      },
    })
    await wait(10)
    vi.mocked(session.keepMine).mockImplementation(async () => {
      session.keeping.value = true
      session.conflict.value = undefined
    })
    await wrapper.findAll('.cwa-tiptap-conflict-button')[0]!.trigger('click')
    await nextTick()
    const settle = async () => {
      fake.lock()
      await nextTick()
      fake.unlock({ edit: room => firstText(room).insert(15, 'xy') })
      session.keeping.value = false
      await wait(10)
    }
    return { ...field, settle }
  }

  test('a key typed once it settles goes after the keys it put back, in the doc and the room', async () => {
    const { editor, settle } = await kept()
    await settle()

    type(editor, 'z')

    expect([editor().getText(), sessions.text(TEXT)]).toEqual(['Intro below it.xyz\n\nalpha1', 'Intro below it.xyz\n\nalpha1'])
  })

  test('keys typed while it runs go in after the keys it put back', async () => {
    const { editor, settle } = await kept()
    const held = type(editor, 'zw')

    await settle()

    expect([held, editor().getText(), sessions.text(TEXT)]).toEqual([[true, true], 'Intro below it.xyzw\n\nalpha1', 'Intro below it.xyzw\n\nalpha1'])
  })

  test('a click made while it runs keeps its caret', async () => {
    const { editor, settle } = await kept()
    editor().commands.setTextSelection(6)

    await settle()
    type(editor, 'z')

    expect(sessions.text(TEXT)).toBe('Introz below it.xy\n\nalpha1')
  })

  test.each([
    ['up to', 6, 16, 'Introzxy\n\nalpha1'],
    ['on from', 16, 20, 'Intro below it.zpha1'],
  ])('a selection made %s the caret while it runs is kept', async (_, anchor, head, typed) => {
    const { editor, settle } = await kept()
    editor().view.dispatch(editor().state.tr.setSelection(TextSelection.create(editor().state.doc, anchor, head)))

    await settle()
    type(editor, 'z')

    expect(sessions.text(TEXT)).toBe(typed)
  })
})

test('a key typed once Keep mine puts back the words a change took out goes after them, in the doc and the room', async () => {
  const { editor, wrapper, fake, session, lock } = await locked('<p>Hello mine</p>', 11)
  const text = (room: Y.Doc) => (room.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
  await lock()
  fake.unlock({ edit: room => text(room).delete(5, 5), conflict: () => ({ text: 'Hello mine', notice: 'Published by Ann' }) })
  await wait(10)
  vi.mocked(session.keepMine).mockImplementation(async () => {
    session.keeping.value = true
    session.conflict.value = undefined
  })
  await wrapper.findAll('.cwa-tiptap-conflict-button')[0]!.trigger('click')
  await nextTick()
  await lock()
  fake.unlock({ edit: room => text(room).insert(5, ' mine') })
  session.keeping.value = false
  await wait(10)

  editor().commands.insertContent('z')

  expect([editor().getText(), sessions.text(TEXT)]).toEqual(['Hello minez', 'Hello minez'])
})
