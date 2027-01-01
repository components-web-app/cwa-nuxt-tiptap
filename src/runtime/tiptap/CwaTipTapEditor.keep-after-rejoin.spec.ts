import { afterEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { computed, nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { useCwaRealtime } from '#imports'
import { CwaEvents } from '#cwa/events/cwa-events'
import { CWA_EVENTS } from '#cwa/events/event-map'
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

async function locked(html = '<p>Hello</p>', at = 4) {
  const model = resourceModel(html)
  sessions.seeds[TEXT] = html
  current.cwa = pageOf(events, () => model.stored.value).cwa
  const props = { model: model.field as any, iri: LIVE, field: 'html' }
  const wrapper = mount(CwaTipTapEditor, { props, attachTo: document.body })
  mounted.push(wrapper)
  const editor = () => editorOf(wrapper)!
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

describe.each([['Keep mine', 'keepMine', 0], ['Use theirs', 'useTheirs', 1]] as const)('%s on the conflict a rejoin shows as it rebuilds the editor that had the focus', (_, call, index) => {
  test('the message takes the focus from the editor taken out, gives it back to the text at its caret when closed, and keys typed straight after go in there, in the doc and the room', async () => {
    const { wrapper, editor, fake, session } = await locked('<p>one two three four five Hello</p>', 25)
    const first = editor()
    sessions.timing.afterBuild = () => {
      sessions.timing.afterBuild = undefined
      fake.deps.ports.lockInput()
      session.conflict.value = { text: 'one two three four five Hello mine', notice: 'taken out' }
      fake.deps.ports.unlockInput(false)
    }
    fake.drop()
    await vi.waitFor(() => expect(editor()).not.toBe(first))
    await wait(10)
    const atConflict = document.activeElement === wrapper.find('.cwa-tiptap-conflict').element
    vi.mocked(session[call]).mockImplementation(async () => {
      session.keeping.value = call === 'keepMine'
      session.conflict.value = undefined
    })

    await wrapper.findAll('.cwa-tiptap-conflict-button')[index]!.trigger('click')
    await nextTick()
    const typed = document.activeElement
    ;[...'six '].forEach((ch) => {
      const key = pressKey(ch, {}, typed!)
      editor().view.dom.contains(typed) && !key.defaultPrevented && editor().commands.insertContent(ch)
    })
    fake.lock()
    await nextTick()
    fake.unlock()
    session.keeping.value = false
    await wait(10)

    expect([atConflict, typed === editor().view.dom, editor().getText(), sessions.text(TEXT)]).toEqual([true, true, 'one two three four five six Hello', 'one two three four five six Hello'])
  })

  test('the message opened while the focus is in another field leaves it there, and closing it leaves it there too', async () => {
    const { wrapper, editor, fake, session } = await locked('<p>one two three four five Hello</p>', 25)
    const other = document.body.appendChild(document.createElement('input'))
    other.focus()
    const first = editor()
    sessions.timing.afterBuild = () => {
      sessions.timing.afterBuild = undefined
      session.conflict.value = { text: 'one two three four five Hello mine', notice: 'taken out' }
    }
    fake.drop()
    await vi.waitFor(() => expect(editor()).not.toBe(first))
    await wait(10)
    const atConflict = document.activeElement === other
    vi.mocked(session[call]).mockImplementation(async () => {
      session.conflict.value = undefined
    })

    await wrapper.findAll('.cwa-tiptap-conflict-button')[index]!.trigger('click')
    await nextTick()

    expect([atConflict, document.activeElement === other, editor().view.hasFocus()]).toEqual([true, true, false])
  })
})

test('keys typed straight after Keep mine, before its lock comes, are held through the kept text replacing the room and go in once at its unlock, editable and with no conflict', async () => {
  const { wrapper, editor, fake, session } = await locked('<p>one two three four five Hello</p>', 25)
  const first = editor()
  sessions.timing.afterBuild = () => {
    sessions.timing.afterBuild = undefined
    fake.deps.ports.lockInput()
    session.conflict.value = { text: 'one two three four five Hello mine', notice: 'taken out' }
    fake.deps.ports.unlockInput(false)
  }
  fake.drop()
  await vi.waitFor(() => expect(editor()).not.toBe(first))
  await wait(10)
  vi.mocked(session.keepMine).mockImplementation(async () => {
    session.keeping.value = true
    session.conflict.value = undefined
  })

  await wrapper.findAll('.cwa-tiptap-conflict-button')[0]!.trigger('click')
  await nextTick()
  const held = [...'six '].map((key) => {
    const event = pressKey(key, {}, document.activeElement!)
    event.defaultPrevented || editor().commands.insertContent(key)
    return event.defaultPrevented
  })
  fake.lock()
  await nextTick()
  fake.unlock({ edit: sessions.replace('<p>one two three four five Hello mine</p>') })
  session.keeping.value = false
  await wait(10)

  expect([held, editor().getText().split('six').length - 1, sessions.text(TEXT), editor().isEditable, readOnly(editor()), session.conflict.value]).toEqual([
    [true, true, true, true],
    1,
    editor().getText(),
    true,
    false,
    undefined,
  ])
})

describe('while a Keep mine chosen on a rejoin\'s conflict waits for its lock', () => {
  async function keeping() {
    const field = await locked('<p>one two three four five Hello</p>', 25)
    const { wrapper, editor, fake, session } = field
    const first = editor()
    sessions.timing.afterBuild = () => {
      sessions.timing.afterBuild = undefined
      fake.deps.ports.lockInput()
      session.conflict.value = { text: 'one two three four five Hello mine', notice: 'taken out' }
      fake.deps.ports.unlockInput(false)
    }
    fake.drop()
    await vi.waitFor(() => expect(editor()).not.toBe(first))
    await wait(10)
    vi.mocked(session.keepMine).mockImplementation(async () => {
      session.keeping.value = true
      session.conflict.value = undefined
    })
    await wrapper.findAll('.cwa-tiptap-conflict-button')[0]!.trigger('click')
    await nextTick()
    const type = (text: string) => [...text].map((key) => {
      const event = pressKey(key, {}, document.activeElement!)
      event.defaultPrevented || editor().commands.insertContent(key)
      return event.defaultPrevented
    })
    return { ...field, type }
  }

  test('keys typed after another op\'s unlock and before Keep mine\'s own lock are held through the kept text and go in once', async () => {
    const { editor, fake, session, type } = await keeping()
    fake.lock()
    await nextTick()
    fake.unlock()
    await wait(10)

    const held = type('six ')
    fake.lock()
    await nextTick()
    fake.unlock({ edit: sessions.replace('<p>one two three four five Hello mine</p>') })
    session.keeping.value = false
    await wait(10)

    expect([held, editor().getText().split('six').length - 1, sessions.text(TEXT), session.conflict.value]).toEqual([[true, true, true, true], 1, editor().getText(), undefined])
  })

  test('keys typed before another op\'s lock, with Keep mine waiting behind it, stay out of the room through that op\'s unlock and go in once after Keep mine', async () => {
    const { editor, fake, session, type } = await keeping()

    const held = type('six ')
    fake.lock()
    await nextTick()
    fake.unlock()
    await wait(10)
    const between = sessions.text(TEXT)
    fake.lock()
    await nextTick()
    fake.unlock({ edit: sessions.replace('<p>one two three four five Hello mine</p>') })
    session.keeping.value = false
    await wait(10)

    expect([held, between, editor().getText().split('six').length - 1, sessions.text(TEXT), session.conflict.value]).toEqual([[true, true, true, true], 'one two three four five Hello', 1, editor().getText(), undefined])
  })

  test('the text reads as locked, read-only with the held note, until Keep mine settles', async () => {
    const { wrapper, editor, fake, session } = await keeping()
    await wait(10)
    const waiting = { readOnly: readOnly(editor()), held: wrapper.find('.cwa-tiptap-held').exists() }
    fake.lock()
    await nextTick()
    fake.unlock()
    session.keeping.value = false
    await wait(10)

    expect([waiting, { readOnly: readOnly(editor()), held: wrapper.find('.cwa-tiptap-held').exists() }]).toEqual([{ readOnly: true, held: true }, { readOnly: false, held: false }])
  })

  test('nothing else changes the text before the keys held go in', async () => {
    const { editor, fake, session, type } = await keeping()

    const held = type('six')
    editor().commands.insertContent('pasted')
    const meanwhile = editor().getText()
    fake.lock()
    await nextTick()
    fake.unlock()
    session.keeping.value = false
    await wait(10)

    expect([held, meanwhile, editor().getText().includes('pasted'), editor().getText().split('six').length - 1]).toEqual([[true, true, true], 'one two three four five Hello', false, 1])
  })

  test('keys typed before a Keep mine that fails wait while its conflict message is back, and go in once it closes', async () => {
    const { editor, session, type } = await keeping()

    const held = type('six')
    session.conflict.value = { text: 'one two three four five Hello mine', notice: 'taken out' }
    session.keeping.value = false
    await wait(10)
    const whileShown = editor().getText()
    session.conflict.value = undefined
    await wait(10)

    expect([held, whileShown, editor().getText().split('six').length - 1, sessions.text(TEXT)]).toEqual([[true, true, true], 'one two three four five Hello', 1, editor().getText()])
  })

  test('keys typed before Keep mine\'s lock and during it go in once each, in order', async () => {
    const { editor, fake, session, type } = await keeping()

    const before = type('si')
    fake.lock()
    await nextTick()
    const during = type('x ')
    fake.unlock({ edit: sessions.replace('<p>one two three four five Hello mine</p>') })
    session.keeping.value = false
    await wait(10)

    expect([before, during, editor().getText(), sessions.text(TEXT)]).toEqual([[true, true], [true, true], 'one two three four five six Hello mine', 'one two three four five six Hello mine'])
  })
})

test('a key pressed straight after a Keep mine the server never answers stays out of the text until it is given up, waits behind the conflict message that comes back, and goes in once the person chooses, the text then taking clicks and typing, in the doc and the room', async () => {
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
  const early = pressKey('!', {}, editor().view.dom)
  await wait(2100)
  const waiting = editor().getText()
  session.conflict.value = { text: 'one two three four five Hello', notice: 'taken out' }
  session.keeping.value = false
  session.ladder.value = undefined
  await wait(10)
  const givenUp = editor().getText()
  session.conflict.value = undefined
  await wait(10)

  editor().commands.setTextSelection(endOf(editor()))
  editor().view.focus()
  const key = pressKey('s', {}, editor().view.dom)
  editor().commands.insertContent(' six')
  await wait(10)

  expect([early.defaultPrevented, waiting, givenUp, key.defaultPrevented, readOnly(editor()), editor().getText(), sessions.text(TEXT)]).toEqual([true, 'Hello', 'Hello', false, false, 'Hello! six', 'Hello! six'])
})

test('a key pressed while a Keep mine runs goes in once, when the person chooses on the message that came back as it was given up, though its late lock and an unlock that changes nothing come meanwhile', async () => {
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
  await wait(10)
  editor().commands.setTextSelection(endOf(editor()))
  editor().view.focus()
  const held = pressKey('!', {}, editor().view.dom)
  session.conflict.value = { text: 'one two three four five Hello', notice: 'taken out', unkept: true }
  session.keeping.value = false
  await wait(10)

  fake.lock()
  await nextTick()
  fake.unlock()
  await wait(10)
  const meanwhile = [editor().getText(), wrapper.findAll('.cwa-tiptap-conflict').length]
  session.conflict.value = undefined
  await wait(10)

  expect([held.defaultPrevented, meanwhile, editor().getText(), sessions.text(TEXT)]).toEqual([true, ['Hello', 1], 'Hello!', 'Hello!'])
})

test('a conflict message back after a Keep mine that wasn\'t kept says the server didn\'t answer in time, so the person chooses again', async () => {
  const { wrapper, session } = await locked()

  session.conflict.value = { text: 'Hello mine', notice: 'taken out', unkept: true }
  await wait(10)

  expect(wrapper.find('.cwa-tiptap-conflict').text()).toContain('The server didn\'t answer in time, so your version wasn\'t kept. Choose again.')
})

test('a long wait for the hello shows the text as locked, read-only with the held note, so nobody types into a text that looks editable', async () => {
  const { wrapper, editor, fake } = await locked()

  fake.deps.ports.lockInput()
  fake.session.awaiting.value = true
  await wait(10)

  expect([fake.session.locked.value, readOnly(editor()), wrapper.find('.cwa-tiptap-held').exists()]).toEqual([false, true, true])
})
