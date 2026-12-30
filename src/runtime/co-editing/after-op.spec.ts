import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { afterOp, afterUnheld } from './after-op'
import { ownChanges } from './own-changes'
import { D, P, peer, saveOf, sync } from '../../../test/utils/y-peers'

const fromRoom = (origin: unknown) => origin === 'sync'

function locked(typed?: string, { reached = true } = {}) {
  const room = peer(1)
  room.set(D(P('alpha beta')), 'owner')
  const saved = saveOf(room.doc)
  const window = peer(11, Y.encodeStateAsUpdate(room.doc))
  const own = ownChanges(window.doc, fromRoom)
  typed && window.set(D(P(typed)))
  reached && sync(window, room)
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(window.doc))
  const atLock = Y.encodeStateVector(room.doc)
  const ports = { lockInput: vi.fn(), held: vi.fn((doc: Y.Doc) => ({ text: `${peer(0, Y.encodeStateAsUpdate(doc)).text()} +held`, words: doc, typed: false })), unlockInput: vi.fn(), bare: (doc: Y.Doc) => doc, clearUndo: vi.fn(), focused: () => false }
  const prior = saveOf(room.doc)
  const unlocked = (base = saved, notice?: string, changed = true) => afterOp({ copy, own, changed, sv: Y.encodeStateVector(room.doc), edit: Y.encodeStateAsUpdate(room.doc, atLock), base, prior, ports, ...(notice && { notice }) })?.conflict
  return { room, saved, window, copy, ports, unlocked }
}

describe('the base rule at an unlock', () => {
  test('20: unsaved words an outside write removed show the message, with those words', () => {
    const { room, ports, unlocked } = locked('alpha beta mine')
    room.set(D(P('outside')), 'outside')

    const shown = unlocked(undefined, 'Changed outside the editor')

    expect([shown, ports.unlockInput.mock.calls, ports.clearUndo.mock.calls.length]).toEqual([{ text: 'alpha beta mine +held', notice: 'Changed outside the editor' }, [[false]], 0])
  })

  test('21: unsaved words a restore removed show the message', () => {
    const { room, unlocked } = locked('alpha beta mine')
    room.set(D(P('restored')), 'restore')

    expect(unlocked()?.text).toBe('alpha beta mine +held')
  })

  test('22: a window whose words were all saved before the op shows nothing, clears undo and replays its keys', () => {
    const { room, ports, unlocked } = locked('alpha beta mine')
    const cut = saveOf(room.doc)
    room.set(D(P('restored')), 'restore')

    expect([unlocked(cut), ports.clearUndo.mock.calls.length, ports.unlockInput.mock.calls]).toEqual([undefined, 1, [[true]]])
  })

  test('23: the publisher, whose cut save holds its words, shows nothing after a publish', () => {
    const { room, unlocked } = locked('alpha beta mine')

    expect(unlocked(saveOf(room.doc))).toBeUndefined()
  })

  test('typing that never reached the server before the lock shows the message after an op that changed the text', () => {
    const { room, unlocked } = locked('alpha beta lost', { reached: false })
    room.set(D(P('restored')), 'restore')

    expect(unlocked()?.text).toBe('alpha beta lost +held')
  })

  test('unsaved words an op that changed the text left in place never show the message', () => {
    const { room, unlocked } = locked('alpha beta mine')
    room.set(D(P('alpha beta mine theirs')), 'outside')

    expect(unlocked()).toBeUndefined()
  })

  test('typing that never reached the server before the lock never shows the message after an op that changed nothing, and the keys replay', () => {
    const { ports, unlocked } = locked('alpha beta lost', { reached: false })

    expect([unlocked(undefined, undefined, false), ports.unlockInput.mock.calls]).toEqual([undefined, [[true]]])
  })

  test('an op that changed nothing, as one aborted at its cut save, never shows the message to a window whose typing reached the room unsaved', () => {
    const { ports, unlocked } = locked('alpha beta unsaved')

    expect([unlocked(undefined, undefined, false), ports.unlockInput.mock.calls]).toEqual([undefined, [[true]]])
  })

  test('unsaved words someone else erased while an op that changed nothing held the lock never show the message', () => {
    const { room, ports, unlocked } = locked('alpha beta mine')
    room.set(D(P('alpha beta')), 'theirs')

    expect([unlocked(undefined, undefined, false), ports.clearUndo.mock.calls.length, ports.unlockInput.mock.calls]).toEqual([undefined, 1, [[true]]])
  })

  test('unsaved words an edit left in place never show the message, though other text changed', () => {
    const { room, unlocked } = locked('alpha beta unsaved')
    room.set(D(P('alpha beta unsaved'), P('added')), 'restore')

    expect(unlocked()).toBeUndefined()
  })

  test('24: the message\'s text is taken from the lock-time copy with the held keys, never the live doc the edit changed', () => {
    const { room, window, copy, ports, unlocked } = locked('alpha beta mine')
    room.set(D(P('outside')), 'outside')
    sync(room, window)

    unlocked()

    expect([ports.held.mock.calls[0]?.[0] === copy, window.text()]).toEqual([true, 'outside'])
  })

  test('another window\'s unsaved words an edit removed never show this one the message', () => {
    const { room, unlocked } = locked()
    const other = peer(21, Y.encodeStateAsUpdate(room.doc))
    other.set(D(P('alpha beta theirs')))
    sync(other, room)
    room.set(D(P('outside')), 'outside')

    expect(unlocked()).toBeUndefined()
  })
})

function landedFirst(typed: string) {
  const room = peer(1)
  room.set(D(P('alpha beta')), 'owner')
  const saved = saveOf(room.doc)
  const window = peer(11, Y.encodeStateAsUpdate(room.doc), new Y.Doc({ gc: false }))
  const own = ownChanges(window.doc, fromRoom)
  window.set(D(P(typed)))
  sync(window, room)
  const ports = { lockInput: vi.fn(), held: vi.fn((doc: Y.Doc) => ({ text: peer(0, Y.encodeStateAsUpdate(doc)).text(), words: doc, typed: false })), unlockInput: vi.fn(), bare: (doc: Y.Doc) => doc, clearUndo: vi.fn(), focused: () => false }
  let prior = saveOf(room.doc)
  let atLock = Y.encodeStateVector(room.doc)
  return {
    room,
    window,
    ports,
    before() {
      prior = saveOf(room.doc)
      atLock = Y.encodeStateVector(room.doc)
    },
    op(text: string) {
      room.set(D(P(text)), 'restore')
      Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(room.doc, Y.encodeStateVector(window.doc)), 'sync')
    },
    unlocked() {
      const copy = new Y.Doc({ gc: false })
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(window.doc))
      return afterOp({ copy, own, changed: true, sv: Y.encodeStateVector(room.doc), edit: Y.encodeStateAsUpdate(room.doc, atLock), base: saved, prior, ports })
    },
  }
}

describe('the base rule when the op\'s edit reached the window before its lock', () => {
  test('unsaved words the edit removed still show the message, with those words, and the words to keep are the window\'s from before the edit', () => {
    const { op, unlocked } = landedFirst('alpha beta mine')
    op('restored')

    const shown = unlocked()

    expect([shown?.conflict.text, shown && peer(0, Y.encodeStateAsUpdate(shown.words)).text()]).toEqual(['alpha beta mine', 'alpha beta mine'])
  })

  test('a word the window erased itself, though the edit removed it too, never shows the message', () => {
    const { window, op, before, unlocked } = landedFirst('alpha beta mine')
    window.set(D(P('alpha beta')))
    before()
    op('restored')

    expect([window.text(), unlocked()]).toEqual(['restored', undefined])
  })

  test('the words to keep leave out a word the window erased itself, though the edit removed it too', () => {
    const { window, op, before, unlocked } = landedFirst('alpha beta mine gone')
    window.set(D(P('alpha beta mine')))
    before()
    op('restored')

    expect(unlocked()?.conflict.text).toBe('alpha beta mine')
  })

  test('a word someone else erased before the op never shows the message', () => {
    const { room, window, op, before, unlocked } = landedFirst('alpha beta mine')
    const other = peer(21, Y.encodeStateAsUpdate(room.doc))
    other.set(D(P('alpha beta')))
    sync(other, room)
    sync(room, window)
    before()
    op('restored')

    expect([window.text(), unlocked()]).toEqual(['restored', undefined])
  })
})

describe('the check at an unlock whose lock never came', () => {
  function replaced(typed: string, beforeOp?: (other: ReturnType<typeof peer>) => void) {
    const room = peer(1)
    room.set(D(P('alpha beta')), 'owner')
    const first = saveOf(room.doc)
    const window = peer(11, Y.encodeStateAsUpdate(room.doc), new Y.Doc({ gc: false }))
    const own = ownChanges(window.doc, fromRoom)
    window.set(D(P(typed)))
    sync(window, room)
    if (beforeOp) {
      const other = peer(21, Y.encodeStateAsUpdate(room.doc))
      beforeOp(other)
      sync(other, room)
      sync(room, window)
    }
    const prior = saveOf(room.doc)
    const atLock = Y.encodeStateVector(room.doc)
    const fragment = room.doc.getXmlFragment('default')
    room.doc.transact(() => {
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText('restored')])
      fragment.delete(0, 1)
      fragment.insert(0, [paragraph])
    }, 'restore')
    const edit = Y.encodeStateAsUpdate(room.doc, atLock)
    const ports = { held: (doc: Y.Doc) => ({ text: peer(0, Y.encodeStateAsUpdate(doc)).text(), words: doc, typed: false }) }
    return {
      room,
      window,
      first,
      prior,
      edit,
      checked: (base: Uint8Array) => {
        const copy = new Y.Doc({ gc: false })
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(window.doc))
        return afterUnheld({ copy, own, changed: true, edit, base, prior, ports })
      },
    }
  }

  test('words the window typed into a paragraph the op had already deleted, before the edit reached it, still show', () => {
    const { room, window, prior, edit, checked } = replaced('alpha beta mine')
    window.set(D(P('alpha beta mine late')))
    Y.applyUpdate(room.doc, Y.encodeStateAsUpdate(window.doc, Y.encodeStateVector(room.doc)), 'sync')
    Y.applyUpdate(window.doc, edit, 'sync')

    expect([window.text(), checked(prior)?.conflict.text]).toEqual(['restored', 'alpha beta mine late'])
  })

  test('the words shown keep what the window typed into the op\'s own text after its edit came, and every later word of the window\'s', () => {
    const { window, first, edit, checked } = replaced('alpha beta mine')
    Y.applyUpdate(window.doc, edit, 'sync')
    const restored = (window.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
    restored.insert(8, ' more')
    restored.insert(0, 'then ')

    const text = checked(first)?.conflict.text ?? ''

    expect(['mine', 'more', 'then'].map(word => text.includes(word))).toEqual([true, true, true])
  })

  test('words a co-editor moved into a new paragraph after the op show once in the words to keep', () => {
    const room = peer(1)
    room.set(D(P('alpha beta'), P('gamma delta')), 'owner')
    const first = saveOf(room.doc)
    const window = peer(11, Y.encodeStateAsUpdate(room.doc), new Y.Doc({ gc: false }))
    const own = ownChanges(window.doc, fromRoom)
    window.set(D(P('alpha beta mine'), P('gamma delta')))
    sync(window, room)
    const prior = saveOf(room.doc)
    const atLock = Y.encodeStateVector(room.doc)
    room.set(D(P('restored'), P('gamma delta')), 'restore')
    const edit = Y.encodeStateAsUpdate(room.doc, atLock)
    const other = peer(21, Y.encodeStateAsUpdate(room.doc))
    other.set(D(P('restored'), P('gamma'), P('delta')))
    sync(other, room)
    Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(room.doc, Y.encodeStateVector(window.doc)), 'sync')
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(window.doc))

    const shown = afterUnheld({ copy, own, changed: true, edit, base: first, prior, ports: { held: (doc: Y.Doc) => ({ text: peer(0, Y.encodeStateAsUpdate(doc)).text(), words: doc, typed: false }) } })

    expect(shown?.conflict.text).toBe('alpha beta mine gamma delta')
  })

  test('a word a co-editor erased before the op, inside a paragraph the op deleted, stays out of the words to keep', () => {
    const { room, window, first, checked } = replaced('alpha beta mine', other => other.set(D(P('alpha mine'))))
    Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(room.doc, Y.encodeStateVector(window.doc)), 'sync')

    expect(checked(first)?.conflict.text).toBe('alpha mine')
  })

  test('words the window typed into a new paragraph inside a quote the op had already deleted, before the edit reached it, still show', () => {
    const element = (name: string, children: (Y.XmlElement | Y.XmlText)[]) => {
      const made = new Y.XmlElement(name)
      made.insert(0, children)
      return made
    }
    const room = new Y.Doc({ gc: false })
    room.clientID = 1
    room.transact(() => room.getXmlFragment('default').insert(0, [element('blockquote', [element('paragraph', [new Y.XmlText('alpha')])])]), 'owner')
    const first = saveOf(room)
    const window = new Y.Doc({ gc: false })
    window.clientID = 11
    Y.applyUpdate(window, Y.encodeStateAsUpdate(room), 'sync')
    const own = ownChanges(window, fromRoom)
    window.transact(() => (window.getXmlFragment('default').get(0) as Y.XmlElement).insert(1, [element('paragraph', [new Y.XmlText('mine')])]))
    const prior = saveOf(room)
    const atLock = Y.encodeStateVector(room)
    room.transact(() => {
      room.getXmlFragment('default').delete(0, 1)
      room.getXmlFragment('default').insert(0, [element('paragraph', [new Y.XmlText('restored')])])
    }, 'restore')
    const edit = Y.encodeStateAsUpdate(room, atLock)
    Y.applyUpdate(room, Y.encodeStateAsUpdate(window, Y.encodeStateVector(room)), 'sync')
    Y.applyUpdate(window, edit, 'sync')
    const copy = new Y.Doc({ gc: false })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(window))

    const shown = afterUnheld({ copy, own, changed: true, edit, base: first, prior, ports: { held: (doc: Y.Doc) => ({ text: doc.getXmlFragment('default').toString(), words: doc, typed: false }) } })

    expect(shown?.conflict.text).toBe('<blockquote><paragraph>alpha</paragraph><paragraph>mine</paragraph></blockquote>')
  })
})
