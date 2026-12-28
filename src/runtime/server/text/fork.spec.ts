import { expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { forkOf } from './fork'

vi.mock('../access/grants', () => ({ newClientId: () => 4_000_000_001 }))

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
