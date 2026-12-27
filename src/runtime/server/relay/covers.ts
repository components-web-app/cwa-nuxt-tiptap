// Tells when a doc holds everything a state vector names, at once or as soon as the update that completes it lands.
import * as Y from 'yjs'

export function covers(doc: Y.Doc, sv: Uint8Array) {
  const held = Y.decodeStateVector(Y.encodeStateVector(doc))
  return [...Y.decodeStateVector(sv)].every(([client, clock]) => (held.get(client) ?? 0) >= clock)
}

export function whenCovered(doc: Y.Doc, sv: Uint8Array, done: () => void) {
  if (covers(doc, sv)) {
    done()
    return () => {}
  }
  const check = () => {
    if (covers(doc, sv)) {
      doc.off('update', check)
      done()
    }
  }
  doc.on('update', check)
  return () => doc.off('update', check)
}
