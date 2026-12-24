import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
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

describe('the base rule: a window moving rooms shows the conflict message only for its own changes the room\'s base lacks', () => {
  test('a window moving rooms with nothing past the base just switches', () => {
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

  test('a fully saved live window shows nothing after a publish, whose base for it is the live version\'s own cut save', () => {
    const live = owner(3)
    const { window, own } = windowOn(live, 16)
    window.set(D(P('alpha beta saved')))
    sync(window, live)
    const draft = owner(1)
    const liveCutSave = saveOf(live.doc)

    const published = seed(Y.encodeStateAsUpdate(draft.doc), D(P('alpha beta')))

    expect([published.text(), own.pastBase(liveCutSave)]).toEqual(['alpha beta', false])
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
