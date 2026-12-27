// Whether a document already holds every change an update carries, its structs and its deletions.
import * as Y from 'yjs'

export const holdsAll = (doc: Y.Doc, update: Uint8Array) => Y.snapshotContainsUpdate(Y.snapshot(doc), update)
