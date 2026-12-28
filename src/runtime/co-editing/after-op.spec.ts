import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { afterOp } from './after-op'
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
  const ports = { lockInput: vi.fn(), heldText: vi.fn((doc: Y.Doc) => `${peer(0, Y.encodeStateAsUpdate(doc)).text()} +held`), unlockInput: vi.fn(), clearUndo: vi.fn(), focused: () => false }
  const unlocked = (base = saved, notice?: string, changed = true) => afterOp({ copy, own, changed, sv: Y.encodeStateVector(room.doc), edit: Y.encodeStateAsUpdate(room.doc, atLock), base, ports, ...(notice && { notice }) })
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

    expect([ports.heldText.mock.calls[0]?.[0] === copy, window.text()]).toEqual([true, 'outside'])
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
