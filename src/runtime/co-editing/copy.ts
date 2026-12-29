// Copies a document or a state that is never a live room, keeping every item it deleted, so its snapshots and deletes read as the original's: whole, with updates after it, or as it was at a snapshot.
import * as Y from 'yjs'

export function copyOf(from: Y.Doc | Uint8Array, ...updates: Uint8Array[]) {
  const copy = new Y.Doc({ gc: false })
  Y.applyUpdate(copy, from instanceof Uint8Array ? from : Y.encodeStateAsUpdate(from))
  updates.forEach(update => Y.applyUpdate(copy, update))
  return copy
}

export const copyAt = (doc: Y.Doc, snapshot: Y.Snapshot) => Y.createDocFromSnapshot(doc, snapshot, new Y.Doc({ gc: false }))
