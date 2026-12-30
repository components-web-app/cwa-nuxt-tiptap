// Drops what a window's doc holds but can't place yet: it is never the window's own, and its room sends it all again once the room can place it.
import type * as Y from 'yjs'

export function dropWaiting(doc: Y.Doc) {
  doc.store.pendingStructs = null
  doc.store.pendingDs = null
}
