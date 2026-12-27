// Records what a window's own transactions did to a text's document, every clientID it typed under and every delete it made, takes on another join's as its own, keeping only the deletes its document holds, and tells which of those IDs hold words a save lacks, whether a save's snapshot lacks any of it, or deletes words it had not saved before the op, in that document or a copy of it.
import * as Y from 'yjs'

type DeleteSet = Y.Transaction['deleteSet']

function readSnapshot(base: Uint8Array) {
  try {
    return Y.decodeSnapshot(base)
  }
  catch {
    return Y.emptySnapshot
  }
}

export function anyDeleted(set: DeleteSet, found: (id: Y.ID) => boolean) {
  return [...set.clients].some(([client, ranges]) => ranges.some(({ clock, len }: { clock: number, len: number }) => {
    for (let at = clock; at < clock + len; at++) {
      if (found(Y.createID(client, at))) {
        return true
      }
    }
    return false
  }))
}

function heldIn(set: DeleteSet, ds: DeleteSet) {
  const kept = Y.createDeleteSet()
  set.clients.forEach((ranges, client) => {
    const runs: { clock: number, len: number }[] = []
    ranges.forEach(({ clock, len }) => {
      for (let at = clock; at < clock + len; at++) {
        const last = runs.at(-1)
        Y.isDeleted(ds, Y.createID(client, at)) && (last && last.clock + last.len === at ? last.len++ : runs.push({ clock: at, len: 1 }))
      }
    })
    runs.length && kept.clients.set(client, runs)
  })
  return kept
}

function gone(item: Y.Item, ds: DeleteSet) {
  for (let clock = item.id.clock; clock < item.id.clock + item.length; clock++) {
    if (Y.isDeleted(ds, Y.createID(item.id.client, clock))) {
      return true
    }
  }
  return false
}

export interface OwnChanges {
  clients: ReadonlySet<number>
  deletes: readonly DeleteSet[]
  any: () => boolean
  unsaved: (base?: Uint8Array) => number[]
  pastBase: (base: Uint8Array, prior?: Uint8Array, on?: Y.Doc) => boolean
  lostAt: (sv: Uint8Array, base: Uint8Array, edit: Uint8Array, on?: Y.Doc) => boolean
  isOwnDelete: (id: Y.ID) => boolean
  removedIn: (fresh: Y.Doc, on?: Y.Doc) => boolean
  adopt: (from: OwnChanges) => void
  stop: () => void
}

export function ownChanges(doc: Y.Doc, fromRoom: (origin: unknown) => boolean): OwnChanges {
  const clients = new Set<number>()
  const deletes: DeleteSet[] = []
  const own = (transaction: Y.Transaction) => transaction.local && !fromRoom(transaction.origin)
  const after = (transaction: Y.Transaction) => {
    if (own(transaction)) {
      clients.add(doc.clientID)
      transaction.deleteSet.clients.size && deletes.push(transaction.deleteSet)
    }
  }
  doc.on('afterTransaction', after)

  const ownItems = (on: Y.Doc) => [...clients].flatMap(client => (on.store.clients.get(client) ?? []).filter((struct): struct is Y.Item => struct instanceof Y.Item && !struct.deleted))

  function removedUnsaved(on: Y.Doc, base: Y.Snapshot, prior: Y.Snapshot) {
    return ownItems(on).some(item => item.id.clock + item.length > (prior.sv.get(item.id.client) ?? 0) && gone(item, base.ds))
  }

  return {
    clients,
    deletes,
    any: () => clients.size > 0 || deletes.length > 0,
    unsaved(base) {
      const saved = base && readSnapshot(base).sv
      return [...clients].filter(client => !saved || Y.getState(doc.store, client) > (saved.get(client) ?? 0))
    },
    pastBase(base, prior, on = doc) {
      const snapshot = readSnapshot(base)
      return [...clients].some(client => Y.getState(on.store, client) > (snapshot.sv.get(client) ?? 0))
        || deletes.some(set => anyDeleted(set, id => !Y.isDeleted(snapshot.ds, id)))
        || (!!prior && removedUnsaved(on, snapshot, readSnapshot(prior)))
    },
    lostAt(sv, base, edit, on = doc) {
      const room = Y.decodeStateVector(sv)
      if ([...clients].some(client => Y.getState(on.store, client) > (room.get(client) ?? 0))) {
        return true
      }
      const saved = readSnapshot(base).sv
      const after = new Y.Doc({ gc: false })
      Y.applyUpdate(after, Y.encodeStateAsUpdate(on))
      Y.applyUpdate(after, edit)
      const removed = Y.snapshot(after).ds
      after.destroy()
      return ownItems(on).some(item => item.id.clock + item.length > (saved.get(item.id.client) ?? 0) && gone(item, removed))
    },
    isOwnDelete: id => deletes.some(set => Y.isDeleted(set, id)),
    removedIn(fresh, on = doc) {
      const ds = Y.snapshot(fresh).ds
      return ownItems(on).some(item => gone(item, ds))
    },
    adopt(from) {
      from.clients.forEach(client => clients.add(client))
      const ds = Y.snapshot(doc).ds
      deletes.push(...from.deletes.map(set => heldIn(set, ds)).filter(set => set.clients.size))
    },
    stop() {
      doc.off('afterTransaction', after)
    },
  }
}
