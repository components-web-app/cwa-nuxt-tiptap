import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ownChanges } from './own-changes'
import { rejoin } from './rejoin'
import type { RejoinInput } from './rejoin'
import type { Hello, Seen } from './contracts'
import { D, P, peer, saveOf, sync } from '../../../test/utils/y-peers'
import type { Peer } from '../../../test/utils/y-peers'

const fromRoom = (origin: unknown) => origin === 'sync'
const SEEN: Seen = { gen: 0, ops: 7 }

function world() {
  const room = peer(1)
  room.set(D(P('alpha beta')), 'owner')
  const window = peer(11, Y.encodeStateAsUpdate(room.doc))
  const own = ownChanges(window.doc, fromRoom)
  return { room, window, own, saved: saveOf(room.doc) }
}

function decide(room: Peer, window: Peer, own: RejoinInput['own'], hello: Partial<Hello> | undefined, extra: Partial<RejoinInput> = {}) {
  const fresh = peer(99, Y.encodeStateAsUpdate(room.doc))
  const answer = rejoin({
    old: window.doc,
    own,
    seen: SEEN,
    base: undefined,
    fresh: fresh.doc,
    hello: hello && { ...SEEN, base: saveOf(room.doc), ...hello },
    textOf: doc => peer(0, Y.encodeStateAsUpdate(doc)).text(),
    ...extra,
  })
  answer.kind === 'merge' && Y.applyUpdate(fresh.doc, answer.update, 'merge')
  return { answer, fresh }
}

describe('a window rejoining its text with a fresh doc', () => {
  test('a window rejoining as an unlock with a take-out arrives shows its taken-out words, though the base it last heard holds them', () => {
    const { room, window, own } = world()
    window.set(D(P('alpha beta mine')))
    sync(window, room)
    let takenOut: Y.Snapshot['ds'] | undefined
    room.doc.once('afterTransaction', (transaction: Y.Transaction) => takenOut = transaction.deleteSet)
    room.set(D(P('alpha beta')), 'take-out')
    const cut = saveOf(room.doc)

    expect(decide(room, window, own, { base: cut }, { base: cut, changed: true, takeOut: Y.encodeSnapshot(Y.createSnapshot(takenOut!, new Map())) }).answer).toEqual({ kind: 'conflict', text: 'alpha beta mine' })
  })

  test('a window with nothing of its own past the base builds on the fresh doc', () => {
    const { room, window, own } = world()
    window.set(D(P('alpha beta saved')))
    sync(window, room)

    expect(decide(room, window, own, { ops: 9 }).answer).toEqual({ kind: 'build' })
  })

  test('28: a window that dropped with no op meanwhile merges its unsaved words into the others\' typing, with no message', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('mine alpha beta')))
    const other = peer(21, Y.encodeStateAsUpdate(room.doc))
    other.set(D(P('alpha beta theirs')))
    sync(other, room)

    const { answer, fresh } = decide(room, window, own, { base: saved })

    expect([answer.kind, fresh.text()]).toEqual(['merge', 'mine alpha beta theirs'])
  })

  test('a merge carries none of what the old doc holds but can\'t place, so the fresh join has nothing waiting', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('mine alpha beta')))
    const other = peer(21, Y.encodeStateAsUpdate(room.doc))
    other.set(D(P('alpha beta one')))
    const placed = Y.encodeStateVector(other.doc)
    other.set(D(P('alpha beta one two')))
    Y.applyUpdate(window.doc, Y.encodeStateAsUpdate(other.doc, placed), 'sync')
    const waited = !!window.doc.store.pendingStructs

    const { answer, fresh } = decide(room, window, own, { base: saved })

    expect([waited, answer.kind, fresh.doc.store.pendingStructs, fresh.doc.store.pendingDs, fresh.text()]).toEqual([true, 'merge', null, null, 'mine alpha beta'])
  })

  test('28: words that reached the server before the drop are never merged in twice', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('mine alpha beta')))
    sync(window, room)
    window.set(D(P('mine more alpha beta')))

    const { answer, fresh } = decide(room, window, own, { base: saved })

    expect([answer.kind, fresh.text()]).toEqual(['merge', 'mine more alpha beta'])
  })

  test('28: own deletes the server never got are merged in too', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('alpha')))

    const { answer, fresh } = decide(room, window, own, { base: saved })

    expect([answer.kind, fresh.text()]).toEqual(['merge', 'alpha'])
  })

  test('a window on a gen its text was rebuilt into from the stored HTML, under a new lineage, shows its words in the conflict message, never merging its old history into the new one', () => {
    const { room, window, own } = world()
    const other = peer(21, Y.encodeStateAsUpdate(room.doc))
    other.set(D(P('alpha beta theirs')))
    sync(other, room)
    sync(room, window)
    window.set(D(P('mine alpha beta theirs')))
    const rebuilt = peer(77)
    rebuilt.set(D(P('alpha beta theirs')), 'seed')

    const { answer, fresh } = decide(rebuilt, window, own, { base: saveOf(rebuilt.doc) })

    expect([answer, fresh.text()]).toEqual([{ kind: 'conflict', text: 'mine alpha beta theirs' }, 'alpha beta theirs'])
  })

  test('a window whose only words past the seed are its own, on a gen rebuilt into from other HTML, shows them in the conflict message', () => {
    const { window, own } = world()
    window.set(D(P('mine alpha beta')))
    const rebuilt = peer(77)
    rebuilt.set(D(P('alpha beta')), 'seed')

    expect(decide(rebuilt, window, own, { base: saveOf(rebuilt.doc) }).answer).toEqual({ kind: 'conflict', text: 'mine alpha beta' })
  })

  test('a window on a gen rebuilt into as the very same seed merges its unsaved words once', () => {
    const { window, own } = world()
    window.set(D(P('mine alpha beta')))
    const rebuilt = peer(1)
    rebuilt.set(D(P('alpha beta')), 'owner')

    const { answer, fresh } = decide(rebuilt, window, own, { base: saveOf(rebuilt.doc) })

    expect([answer.kind, fresh.text()]).toEqual(['merge', 'mine alpha beta'])
  })

  test('29: a window whose text ran an op while it was away shows its words, with the notice', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('alpha beta mine')))

    expect(decide(room, window, own, { ops: 8, base: saved, notice: 'Restored by Ann' }).answer).toEqual({ kind: 'conflict', text: 'alpha beta mine', notice: 'Restored by Ann' })
  })

  test('29: unsaved words an op removed while the window was away show the message, though the new base holds them', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('alpha beta mine')))
    sync(window, room)
    room.set(D(P('restored')), 'restore')

    expect(decide(room, window, own, { ops: 8 }, { base: saved }).answer).toEqual({ kind: 'conflict', text: 'alpha beta mine' })
  })

  test('29: a lock on the fresh join before the window decided counts as an op', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('alpha beta mine')))

    expect(decide(room, window, own, { base: saved }, { changed: true }).answer.kind).toBe('conflict')
  })

  test('30: an old doc holding others\' words the fresh one lacks never merges that stale copy', () => {
    const { room, window, own, saved } = world()
    const cut = peer(31, Y.encodeStateAsUpdate(room.doc))
    cut.set(D(P('alpha beta dropped')))
    sync(cut, window)
    window.set(D(P('mine alpha beta dropped')))

    const { answer, fresh } = decide(room, window, own, { base: saved })

    expect([answer.kind, fresh.text()]).toEqual(['conflict', 'alpha beta'])
  })

  test('30: an old doc holding others\' deletes the fresh one lacks never merges', () => {
    const { room, window, own, saved } = world()
    const cut = peer(31, Y.encodeStateAsUpdate(room.doc))
    cut.set(D(P('alpha')))
    sync(cut, window)
    window.set(D(P('mine alpha')))

    expect(decide(room, window, own, { base: saved }).answer.kind).toBe('conflict')
  })

  test('own unsaved words the fresh doc deleted show the message, never vanishing in the merge', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('alpha beta mine')))
    sync(window, room)
    room.set(D(P('alpha beta')), 'peer')

    expect(decide(room, window, own, { base: saved }).answer.kind).toBe('conflict')
  })

  test('31: after a crash two windows that both typed unsaved words, each holding the other\'s, both show the message in either order', () => {
    const { room, window, own, saved } = world()
    const other = peer(12, Y.encodeStateAsUpdate(room.doc))
    const theirs = ownChanges(other.doc, fromRoom)
    window.set(D(P('mine alpha beta')))
    sync(window, other)
    other.set(D(P('mine alpha beta theirs')))
    sync(other, window)

    expect([decide(room, window, own, { base: saved }).answer.kind, decide(room, other, theirs, { base: saved }).answer.kind]).toEqual(['conflict', 'conflict'])
  })

  test('32: no answer from the owner counts as changed, judged against the last base the window knew', () => {
    const { room, window, own } = world()
    window.set(D(P('alpha beta saved')))
    sync(window, room)
    const saved = saveOf(room.doc)
    const quiet = decide(room, window, own, undefined, { base: saved }).answer
    window.set(D(P('alpha beta saved mine')))

    expect([quiet, decide(room, window, own, undefined, { base: saved }).answer.kind]).toEqual([{ kind: 'build' }, 'conflict'])
  })

  test('37: a new gen counts as changed', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('alpha beta mine')))

    expect(decide(room, window, own, { gen: 1, base: saved }).answer.kind).toBe('conflict')
  })

  test('37: a window whose typing was all saved builds on a new gen of another lineage, judged against its own last base', () => {
    const { room, window, own } = world()
    window.set(D(P('alpha beta saved')))
    sync(window, room)
    const seeded = peer(5)
    seeded.set(D(P('alpha beta saved')), 'owner')

    expect(decide(room, window, own, { gen: 1, base: saveOf(seeded.doc) }, { base: saveOf(room.doc) }).answer).toEqual({ kind: 'build' })
  })

  test('37: a window with unsaved typing on a new gen of another lineage still shows its words', () => {
    const { room, window, own } = world()
    window.set(D(P('alpha beta saved')))
    sync(window, room)
    const base = saveOf(room.doc)
    window.set(D(P('alpha beta saved mine')))
    const seeded = peer(5)
    seeded.set(D(P('alpha beta saved')), 'owner')

    expect(decide(room, window, own, { gen: 1, base: saveOf(seeded.doc) }, { base }).answer.kind).toBe('conflict')
  })

  test('a window that never saw a hello or an unlock counts as changed', () => {
    const { room, window, own, saved } = world()
    window.set(D(P('alpha beta mine')))

    expect(decide(room, window, own, { base: saved }, { seen: undefined }).answer.kind).toBe('conflict')
  })
})
