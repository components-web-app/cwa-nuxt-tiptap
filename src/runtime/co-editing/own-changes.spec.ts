import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { KEEP_ORIGIN } from './keep-onto'
import { ownChanges } from './own-changes'
import { B, D, H, P, peer, saveOf, seed, sync } from '../../../test/utils/y-peers'
import type { Peer } from '../../../test/utils/y-peers'

const fromRoom = (origin: unknown) => origin === 'sync'

function owner(clientID = 1) {
  const room = peer(clientID)
  room.set(D(P('alpha beta')), 'owner')
  return room
}

function windowOn(room: Peer, clientID: number) {
  const window = peer(clientID, Y.encodeStateAsUpdate(room.doc))
  return { window, own: ownChanges(window.doc, fromRoom) }
}

function takeOverClientId(window: Peer) {
  const before = window.doc.clientID
  const other = peer(0, Y.encodeStateAsUpdate(window.doc))
  other.doc.clientID = before
  other.set(D(P(`${window.text()} x`)), 'typing')
  Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(other.doc, Y.encodeStateVector(window.doc)), 'sync')
  return before
}

const copyOf = (doc: Y.Doc) => {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

describe('the base rule: a window shows the conflict message only for its own changes the base lacks', () => {
  test('a window with nothing past the base shows nothing', () => {
    const room = owner()
    const { own } = windowOn(room, 11)

    expect(own.pastBase(saveOf(room.doc))).toBe(false)
  })

  test('own inserts past the base show the conflict message', () => {
    const room = owner()
    const base = saveOf(room.doc)
    const { window, own } = windowOn(room, 11)

    window.set(D(P('alpha beta LATE')))

    expect(own.pastBase(base)).toBe(true)
  })

  test('a delete-only edit not in the base shows it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 14)
    const base = saveOf(room.doc)

    window.set(D(P('alpha')))
    const next = seed(Y.encodeStateAsUpdate(room.doc), D(P('alpha beta gamma')))

    expect([own.pastBase(base), next.text()]).toEqual([true, 'alpha beta gamma'])
  })

  test('an erasing put in by Keep mine, from an update Yjs reads as another window\'s, not in the base, shows it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 14)
    const base = saveOf(room.doc)
    const old = peer(15, Y.encodeStateAsUpdate(room.doc))
    old.set(D(P('alpha')))

    Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(old.doc, Y.encodeStateVector(window.doc)), KEEP_ORIGIN)

    expect([window.text(), own.pastBase(base)]).toEqual(['alpha', true])
  })

  test('formatting alone, not in the base, shows it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 15)
    const base = saveOf(room.doc)

    window.set(D(P('alpha ', B('beta'))))

    expect(own.pastBase(base)).toBe(true)
  })

  test.each([['and typing goes on under the new one', true], ['with nothing typed since', false]])('typing under a clientID that Yjs replaced shows it, %s', (_, after) => {
    const room = owner(2)
    const { window, own } = windowOn(room, 13)
    const base = saveOf(room.doc)
    window.set(D(P('alpha beta LOST')))

    const before = takeOverClientId(window)
    after && window.set(D(P(`${window.text()} MORE`)))

    expect([window.doc.clientID !== before, own.pastBase(base)]).toEqual([true, true])
  })

  test('unsaved typing in the cut, then an outside write over it, shows it', () => {
    const room = owner()
    const lastSave = saveOf(room.doc)
    const { window, own } = windowOn(room, 12)
    window.set(D(P('alpha beta UNSAVED')))
    sync(window, room)

    const next = seed(Y.encodeStateAsUpdate(room.doc), D(P('outside text')))

    expect([next.text(), own.pastBase(lastSave)]).toEqual(['outside text', true])
  })

  test('typing that reached the owner before the cut, so the cut save holds it, shows nothing', () => {
    const room = owner()
    const { window, own } = windowOn(room, 17)
    window.set(D(P('alpha beta IN')))
    sync(window, room)

    expect(own.pastBase(saveOf(room.doc))).toBe(false)
  })

  test('typing that arrived after the cut shows it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta IN')))
    sync(window, room)
    const cutSave = saveOf(room.doc)

    window.set(D(P('alpha beta IN LATE')))

    expect(own.pastBase(cutSave)).toBe(true)
  })

  test('another window\'s unsaved words never make this one show it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const { window: other } = windowOn(room, 21)
    const base = saveOf(room.doc)

    other.set(D(P('alpha beta THEIRS')))
    sync(other, room)
    sync(room, window)
    other.set(D(P('alpha')))
    sync(other, window)

    expect([window.text(), own.pastBase(base)]).toEqual(['alpha', false])
  })

  test('an Enter and a heading change by this window, not in the base, show it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const base = saveOf(room.doc)

    window.set(D(H('alpha'), P('beta')))

    expect(own.pastBase(base)).toBe(true)
  })

  test('own unsaved words hidden under a paragraph the new base deletes show it', () => {
    const room = owner()
    const prior = saveOf(room.doc)
    const { window: refused } = windowOn(room, 31)
    refused.set(D(P('alpha beta'), P('new')))
    sync(refused, room)
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta'), P('new inside')))
    sync(window, room)
    room.doc.transact(() => room.doc.getXmlFragment('default').delete(1, 1), 'undo')

    expect([own.pastBase(saveOf(room.doc)), own.pastBase(saveOf(room.doc), prior)]).toEqual([false, true])
  })

  test('own words deleted in the new base show it only when they were past the previous base', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta mine')))
    sync(window, room)
    const savedWithMine = saveOf(room.doc)
    room.set(D(P('alpha beta')), 'keep')

    expect([own.pastBase(saveOf(room.doc), savedWithMine), own.pastBase(saveOf(room.doc), Y.encodeSnapshot(Y.emptySnapshot))]).toEqual([false, true])
  })

  test('own words typed and erased before the op never show it', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta gone')))
    window.set(D(P('alpha beta')))
    sync(window, room)

    expect(own.pastBase(saveOf(room.doc), Y.encodeSnapshot(Y.emptySnapshot))).toBe(false)
  })

  test('an own word a take-out removed before the save its unlock names is lost at that unlock', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta mine')))
    sync(window, room)
    const copy = copyOf(window.doc)
    const atLock = Y.encodeStateVector(room.doc)
    let takenOut: Y.Snapshot['ds'] | undefined
    room.doc.once('afterTransaction', (transaction: Y.Transaction) => takenOut = transaction.deleteSet)
    room.set(D(P('alpha beta')), 'take-out')
    const cutSave = saveOf(room.doc)

    expect(own.lostAt(Y.encodeStateVector(room.doc), cutSave, Y.encodeStateAsUpdate(room.doc, atLock), copy, Y.encodeSnapshot(Y.createSnapshot(takenOut!, new Map())))).toBe(true)
  })

  test('own words an op removes from the cut, alive in the base, never show it', () => {
    const room = owner()
    const prior = saveOf(room.doc)
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta cut')))
    sync(window, room)
    const cutSave = saveOf(room.doc)
    seed(Y.encodeStateAsUpdate(room.doc), D(P('restored')))

    expect(own.pastBase(cutSave, prior)).toBe(false)
  })

  test('a base that cannot be read counts every own change as missing, and none as nothing', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const before = own.pastBase(new Uint8Array([255]))

    window.set(D(P('alpha beta x')))

    expect([before, own.pastBase(new Uint8Array([255]))]).toEqual([false, true])
  })

  test('once stopped, it records nothing more', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const base = saveOf(room.doc)

    own.stop()
    window.set(D(P('alpha beta x')))

    expect(own.pastBase(base)).toBe(false)
  })
})

describe('own changes read on a copy, and carried into a fresh doc', () => {
  test('a lock-time copy is read with the window\'s own records, even once the edit removed its words from the live doc', () => {
    const room = owner()
    const prior = saveOf(room.doc)
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta unsaved')))
    sync(window, room)
    const copy = copyOf(window.doc)
    room.set(D(P('outside')), 'outside')
    sync(room, window)
    const base = saveOf(room.doc)

    expect([own.pastBase(base, prior, copy), own.pastBase(base, prior)]).toEqual([true, false])
  })

  test('own words alive in a doc and deleted in a fresh one are found, and others\' never are', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta mine')))
    sync(window, room)
    const fresh = peer(50, Y.encodeStateAsUpdate(room.doc))
    const kept = peer(51, Y.encodeStateAsUpdate(room.doc))
    fresh.set(D(P('alpha beta')))
    kept.set(D(P('beta mine')))

    expect([own.removedIn(fresh.doc), own.removedIn(kept.doc)]).toEqual([true, false])
  })

  test.each([['inserts', 'alpha beta mine'], ['deletes', 'alpha']])('a fresh doc that adopts the old one\'s records counts the old one\'s %s as its own', (_, typed) => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P(typed)))
    const base = saveOf(room.doc)
    const fresh = peer(60, Y.encodeStateAsUpdate(room.doc))
    const freshOwn = ownChanges(fresh.doc, fromRoom)
    Y.applyUpdate(fresh.doc, Y.encodeStateAsUpdate(window.doc, Y.encodeStateVector(fresh.doc)), 'merge')
    const before = [freshOwn.pastBase(base), freshOwn.any()]

    freshOwn.adopt(own)

    expect([before, freshOwn.pastBase(base), freshOwn.any()]).toEqual([[false, false], true, true])
  })

  test('a fresh doc that adopts the old one\'s records takes only the deletes it holds, so a delete the room never got is never past its base', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha')))
    const base = saveOf(room.doc)
    const fresh = peer(60, Y.encodeStateAsUpdate(room.doc))
    const freshOwn = ownChanges(fresh.doc, fromRoom)

    freshOwn.adopt(own)

    expect([own.pastBase(base), freshOwn.pastBase(base), freshOwn.clients.has(11)]).toEqual([true, false, true])
  })
})

describe('own inserts that rewrite or undo words a fresh doc holds deleted', () => {
  function split(window: Peer) {
    window.doc.transact(() => {
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText('beta')])
      ;((window.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(5, 5)
      window.doc.getXmlFragment('default').insert(1, [paragraph])
    })
  }

  test.each([
    ['a split of words the fresh doc deleted', true, (window: Peer) => split(window)],
    ['typing that deletes nothing', false, (window: Peer) => window.set(D(P('alpha beta mine')))],
    ['an undo', true, (window: Peer) => {
      const undo = new Y.UndoManager(window.doc.getXmlFragment('default'), { trackedOrigins: new Set(['typing']) })
      window.set(D(P('alpha')))
      undo.undo()
      undo.destroy()
    }],
  ])('are found for %s, and taken on by the next join', (_, found, change) => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    const fresh = seed(Y.encodeStateAsUpdate(room.doc), D(P('live')))
    change(window)
    const next = windowOn(fresh, 12)
    next.own.adopt(own)

    expect([own.rewroteIn(fresh.doc), next.own.rewroteIn(fresh.doc)]).toEqual([found, found])
  })

  test('that rewrite only the window\'s own words, which the fresh doc never had, are not found', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    window.set(D(P('alpha beta mine words')))
    window.doc.transact(() => {
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText('words')])
      ;((window.doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(15, 6)
      window.doc.getXmlFragment('default').insert(1, [paragraph])
    })
    const fresh = seed(Y.encodeStateAsUpdate(room.doc), D(P('live')))

    expect([window.text(), own.rewroteIn(fresh.doc)]).toEqual(['alpha beta mine words', false])
  })

  test('past a fresh doc that already holds them, are not found', () => {
    const room = owner()
    const { window, own } = windowOn(room, 11)
    split(window)
    sync(window, room)
    const fresh = seed(Y.encodeStateAsUpdate(room.doc), D(P('live')))

    expect(own.rewroteIn(fresh.doc)).toBe(false)
  })
})
