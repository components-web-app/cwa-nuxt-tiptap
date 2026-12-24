// Records what a window's own transactions did to a room's document, every clientID it typed under and every delete it made, and tells whether a save's snapshot lacks any of it.
import * as Y from 'yjs'

function readSnapshot(base: Uint8Array) {
  try {
    return Y.decodeSnapshot(base)
  }
  catch {
    return Y.emptySnapshot
  }
}

export function ownChanges(doc: Y.Doc, fromRoom: (origin: unknown) => boolean) {
  const clients = new Set<number>()
  const deletes: Y.Transaction['deleteSet'][] = []
  const own = (transaction: Y.Transaction) => transaction.local && !fromRoom(transaction.origin)
  const after = (transaction: Y.Transaction) => {
    if (own(transaction)) {
      clients.add(doc.clientID)
      transaction.deleteSet.clients.size && deletes.push(transaction.deleteSet)
    }
  }
  doc.on('afterTransaction', after)

  function deletedPast(base: Y.Snapshot) {
    return deletes.some(set => [...set.clients].some(([client, ranges]) => ranges.some(({ clock, len }: { clock: number, len: number }) => {
      for (let at = clock; at < clock + len; at++) {
        if (!Y.isDeleted(base.ds, Y.createID(client, at))) {
          return true
        }
      }
      return false
    })))
  }

  return {
    pastBase(base: Uint8Array) {
      const snapshot = readSnapshot(base)
      return [...clients].some(client => Y.getState(doc.store, client) > (snapshot.sv.get(client) ?? 0)) || deletedPast(snapshot)
    },
    stop() {
      doc.off('afterTransaction', after)
    },
  }
}
