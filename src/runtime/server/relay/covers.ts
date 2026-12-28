// Tells when a doc holds everything a state vector names, or a snapshot's items and deletes, at once or as soon as the update that completes it lands.
import * as Y from 'yjs'
import { covers as coversDeletes } from '../../co-editing/delete-sets'

function coversVector(doc: Y.Doc, sv: Map<number, number>) {
  const held = Y.decodeStateVector(Y.encodeStateVector(doc))
  return [...sv].every(([client, clock]) => (held.get(client) ?? 0) >= clock)
}

export function covers(doc: Y.Doc, sv: Uint8Array) {
  return coversVector(doc, Y.decodeStateVector(sv))
}

export function holdsSnapshot(doc: Y.Doc, snapshot: Y.Snapshot) {
  return coversVector(doc, snapshot.sv) && coversDeletes(Y.snapshot(doc), snapshot.ds)
}

function whenHeld(doc: Y.Doc, held: () => boolean, done: () => void) {
  if (held()) {
    done()
    return () => {}
  }
  const check = () => {
    if (held()) {
      doc.off('update', check)
      done()
    }
  }
  doc.on('update', check)
  return () => doc.off('update', check)
}

export function whenCovered(doc: Y.Doc, sv: Uint8Array, done: () => void) {
  return whenHeld(doc, () => covers(doc, sv), done)
}

export function whenHolds(doc: Y.Doc, snapshot: Y.Snapshot, done: () => void) {
  return whenHeld(doc, () => holdsSnapshot(doc, snapshot), done)
}
