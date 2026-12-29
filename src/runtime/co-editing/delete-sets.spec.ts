import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { anyDeleted, below, covers, deletedIn, heldIn, insertsWithin, minus, overlap, rangesOf, sizeOf } from './delete-sets'

function setOf(ranges: Record<number, [clock: number, len: number][]>) {
  const set = Y.createDeleteSet()
  Object.entries(ranges).forEach(([client, items]) => rangesOf(set).set(Number(client), items.map(([clock, len]) => ({ clock, len }))))
  return set
}

const plain = (set: Y.Snapshot['ds']) => Object.fromEntries([...rangesOf(set)].map(([client, items]) => [client, items.map(({ clock, len }) => [clock, len])]))

describe('delete sets', () => {
  test('overlap keeps only what both delete sets delete', () => {
    const both = overlap(setOf({ 1: [[0, 5], [8, 2]], 2: [[0, 3]], 3: [[4, 1]] }), setOf({ 1: [[3, 6]], 2: [[3, 2]], 4: [[0, 9]] }))

    expect(plain(both)).toEqual({ 1: [[3, 2], [8, 1]] })
  })

  test('heldIn keeps only the deletes a doc holds', () => {
    const doc = new Y.Doc({ gc: false })
    doc.clientID = 1
    doc.getText('t').insert(0, 'abcdefgh')
    doc.getText('t').delete(1, 2)
    doc.getText('t').delete(4, 1)

    const kept = heldIn(setOf({ 1: [[0, 8]], 2: [[0, 3]] }), Y.snapshot(doc).ds)

    expect(plain(kept)).toEqual({ 1: [[1, 2], [6, 1]] })
  })

  test('covers is true only when a snapshot deletes all of a set', () => {
    const snapshot = Y.createSnapshot(setOf({ 1: [[0, 4]], 2: [[2, 3]] }), new Map())

    expect(covers(snapshot, setOf({ 1: [[1, 3]], 2: [[2, 3]] }))).toBe(true)
    expect(covers(snapshot, setOf({ 1: [[1, 4]] }))).toBe(false)
    expect(covers(snapshot, setOf({ 1: [[0, 2], [3, 2]] }))).toBe(false)
    expect(covers(snapshot, setOf({ 2: [[1, 2]] }))).toBe(false)
    expect(covers(snapshot, setOf({ 1: [[1, 3]], 3: [[0, 1]] }))).toBe(false)
  })

  test('anyDeleted and deletedIn see a delete of the first clock of a range or an item', () => {
    const doc = new Y.Doc()
    doc.clientID = 1
    doc.getText('t').insert(0, 'abc')
    const item = (doc.getText('t') as unknown as { _start: Y.Item })._start

    expect([anyDeleted(setOf({ 1: [[4, 3]] }), id => id.clock === 4), deletedIn(item, setOf({ 1: [[0, 1]] })), deletedIn(item, setOf({ 1: [[3, 1]] }))]).toEqual([true, true, false])
  })

  test('insertsWithin holds an insertion only when the snapshot reaches its last clock', () => {
    const at = (clock: number) => Y.createSnapshot(Y.createDeleteSet(), new Map([[1, clock]]))
    const typed = { insertions: setOf({ 1: [[2, 3]] }) }

    expect([insertsWithin(at(4), typed), insertsWithin(at(5), typed)]).toEqual([false, true])
  })

  test('minus keeps only what one delete set deletes and the other does not, whatever order its ranges come in', () => {
    const left = minus(setOf({ 1: [[8, 4], [0, 6]], 2: [[0, 3]], 3: [[2, 2]] }), setOf({ 1: [[11, 5], [2, 2], [9, 1]], 2: [[0, 3]], 4: [[0, 9]] }))

    expect(plain(left)).toEqual({ 1: [[0, 2], [4, 2], [8, 1], [10, 1]], 3: [[2, 2]] })
  })

  test('below keeps only the deletes of items a state vector holds', () => {
    const held = below(setOf({ 1: [[0, 3], [5, 4]], 2: [[1, 2]], 3: [[0, 1]] }), new Map([[1, 7], [2, 1]]))

    expect(plain(held)).toEqual({ 1: [[0, 3], [5, 2]] })
  })

  test('sizeOf counts every clock a delete set deletes', () => {
    expect(sizeOf(setOf({ 1: [[0, 3], [5, 4]], 2: [[1, 2]] }))).toBe(9)
  })
})
