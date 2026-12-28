// Copies a document or a state that is never a live room, keeping every item it deleted, so its snapshots and deletes read as the original's.
import * as Y from 'yjs'

export function copyOf(from: Y.Doc | Uint8Array) {
  const copy = new Y.Doc({ gc: false })
  Y.applyUpdate(copy, from instanceof Uint8Array ? from : Y.encodeStateAsUpdate(from))
  return copy
}
