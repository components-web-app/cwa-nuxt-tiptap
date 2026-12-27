import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { afterOp } from './after-op'
import { ownChanges } from './own-changes'
import { D, P, peer, saveOf, sync } from '../../../test/utils/y-peers'

const fromRoom = (origin: unknown) => origin === 'sync'

function locked(typed?: string, { reached = true } = {}) {
  const room = peer(1)
  room.set(D(P('alpha beta')), 'owner')
  const prior = saveOf(room.doc)
  const window = peer(11, Y.encodeStateAsUpdate(room.doc))
  const own = ownChanges(window.doc, fromRoom)
  typed && window.set(D(P(typed)))
  reached && sync(window, room)
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(window.doc))
  const ports = { lockInput: vi.fn(), heldText: vi.fn((doc: Y.Doc) => `${peer(0, Y.encodeStateAsUpdate(doc)).text()} +held`), unlockInput: vi.fn(), clearUndo: vi.fn(), focused: () => false }
  return { room, prior, window, own, copy, ports }
}

describe('the base rule at an unlock', () => {
  test('20: unsaved words an outside write removed show the message, with those words', () => {
    const { room, prior, own, copy, ports } = locked('alpha beta mine')
    room.set(D(P('outside')), 'outside')

    const shown = afterOp({ copy, own, base: saveOf(room.doc), prior, ports, notice: 'Changed outside the editor' })

    expect([shown, ports.unlockInput.mock.calls, ports.clearUndo.mock.calls.length]).toEqual([{ text: 'alpha beta mine +held', notice: 'Changed outside the editor' }, [[false]], 0])
  })

  test('21: unsaved words a restore removed show the message', () => {
    const { room, prior, own, copy, ports } = locked('alpha beta mine')
    room.set(D(P('restored')), 'restore')

    expect(afterOp({ copy, own, base: saveOf(room.doc), prior, ports })?.text).toBe('alpha beta mine +held')
  })

  test('22: a window whose words were all saved before the op shows nothing, clears undo and replays its keys', () => {
    const { room, own, copy, ports } = locked('alpha beta mine')
    const saved = saveOf(room.doc)
    room.set(D(P('restored')), 'restore')

    const shown = afterOp({ copy, own, base: saveOf(room.doc), prior: saved, ports })

    expect([shown, ports.clearUndo.mock.calls.length, ports.unlockInput.mock.calls]).toEqual([undefined, 1, [[true]]])
  })

  test('23: the publisher, whose cut save holds its words, shows nothing after a publish', () => {
    const { room, own, copy, ports } = locked('alpha beta mine')
    const cut = saveOf(room.doc)

    expect(afterOp({ copy, own, base: cut, prior: cut, ports })).toBeUndefined()
  })

  test('typing that never reached the server before the lock shows the message, even with no edit', () => {
    const { room, prior, own, copy, ports } = locked('alpha beta lost', { reached: false })

    expect(afterOp({ copy, own, base: saveOf(room.doc), prior, ports })?.text).toBe('alpha beta lost +held')
  })

  test('24: the message\'s text is taken from the lock-time copy with the held keys, never the live doc the edit changed', () => {
    const { room, prior, window, own, copy, ports } = locked('alpha beta mine')
    room.set(D(P('outside')), 'outside')
    sync(room, window)

    afterOp({ copy, own, base: saveOf(room.doc), prior, ports })

    expect([ports.heldText.mock.calls[0]?.[0] === copy, window.text()]).toEqual([true, 'outside'])
  })

  test('another window\'s unsaved words an edit removed never show this one the message', () => {
    const { room, prior, own, copy, ports } = locked()
    const other = peer(21, Y.encodeStateAsUpdate(room.doc))
    other.set(D(P('alpha beta theirs')))
    sync(other, room)
    room.set(D(P('outside')), 'outside')

    expect(afterOp({ copy, own, base: saveOf(room.doc), prior, ports })).toBeUndefined()
  })
})
