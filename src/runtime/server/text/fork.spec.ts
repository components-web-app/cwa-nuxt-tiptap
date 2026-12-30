import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { ISSUED_FROM } from '../access/grants'
import { ABOVE_SEEDS, belowIssued, forkOf, KEYS_FROM } from './fork'

vi.mock('../access/grants', async importOriginal => ({ ...await importOriginal<typeof import('../access/grants')>(), newClientId: () => 4_000_000_001 }))

function room() {
  const doc = new Y.Doc({ gc: false })
  doc.clientID = 7
  doc.getText('t').insert(0, 'Hello world')
  const before = Y.snapshot(doc)
  doc.getText('t').delete(0, 6)
  return { doc, before }
}

test.each([
  ['the room\'s doc', (doc: Y.Doc) => doc],
  ['the room\'s state', (doc: Y.Doc) => Y.encodeStateAsUpdate(doc)],
])('a fork of %s holds its state, keeps every item it deleted, and writes under an editor ID from the grants\' source, never the room\'s', (_, from) => {
  const { doc, before } = room()

  const fork = forkOf(from(doc))
  fork.getText('t').insert(5, '!')

  expect([fork.getText('t').toString(), Y.createDocFromSnapshot(fork, before).getText('t').toString(), new Set(Y.decodeStateVector(Y.encodeStateVector(fork)).keys())]).toEqual(['world!', 'Hello world', new Set([7, 4_000_000_001])])
  expect(doc.getText('t').toString()).toBe('world')
})

const drawing = (...values: bigint[]) => () => {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, values.shift() ?? 0n)
  return bytes
}

describe('the editor ID an operation\'s edit is written under', () => {
  test('is above every seed\'s and below every one keys or windows are typed under', () => {
    const ids = [0n, 2n ** 64n - 1n, 2n ** 51n - 2n ** 32n - 1n, 2n ** 51n - 2n ** 32n, 123_456_789n].map(value => belowIssued(new Y.Doc(), drawing(value)))

    expect(ids.every(id => id >= ABOVE_SEEDS && id < KEYS_FROM && KEYS_FROM < ISSUED_FROM)).toBe(true)
  })

  test('is never one the text already holds', () => {
    const doc = new Y.Doc()
    doc.clientID = ABOVE_SEEDS
    doc.getText('t').insert(0, 'x')

    expect(belowIssued(doc, drawing(0n, 1n))).toBe(ABOVE_SEEDS + 1)
  })
})
