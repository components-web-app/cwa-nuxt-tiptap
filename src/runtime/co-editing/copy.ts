// Copies a document that is never a live room, keeping every item it deleted, so its snapshots and deletes read as the original's.
import * as Y from 'yjs'

export function copyOf(doc: Y.Doc) {
  const copy = new Y.Doc({ gc: false })
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}
