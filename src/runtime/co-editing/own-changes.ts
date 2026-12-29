// Records what a window's own transactions did to a text's document, every clientID it typed under and every delete it made, takes on another join's as its own, keeping only the deletes its document holds, and tells which of those IDs hold words a save lacks, whether a save's snapshot lacks any of it, deletes words it had not saved before the op, holds words an op's take-out removed, or holds words an op's own deletes removed that the window hadn't erased itself and had not saved or the take-out removed, in that document or a copy of it, and gives that document as it was before such an op.
import * as Y from 'yjs'
import { copyOf } from './copy'
import { anyDeleted, deletedIn, heldIn, stateBefore, where } from './delete-sets'
import type { DeleteSet, OpChange } from './delete-sets'

function readSnapshot(base: Uint8Array) {
  try {
    return Y.decodeSnapshot(base)
  }
  catch {
    return Y.emptySnapshot
  }
}

export interface OwnChanges {
  clients: ReadonlySet<number>
  deletes: readonly DeleteSet[]
  any: () => boolean
  unsaved: (base?: Uint8Array) => number[]
  pastBase: (base: Uint8Array, prior?: Uint8Array, on?: Y.Doc, takeOut?: Uint8Array) => boolean
  lostAt: (sv: Uint8Array, base: Uint8Array, edit: Uint8Array, on?: Y.Doc, takeOut?: Uint8Array, op?: OpChange) => boolean
  removedBy: (op: OpChange, base: Uint8Array, on?: Y.Doc, takeOut?: Uint8Array) => boolean
  beforeOp: (op: OpChange, on: Y.Doc) => Y.Doc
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

  const everyItem = (on: Y.Doc) => [...clients].flatMap(client => (on.store.clients.get(client) ?? []).filter((struct): struct is Y.Item => struct instanceof Y.Item))
  const ownItems = (on: Y.Doc) => everyItem(on).filter(item => !item.deleted)

  function takeOutRemoves(takeOut: Uint8Array | undefined) {
    const ds = takeOut && readSnapshot(takeOut).ds
    return (item: Y.Item) => !!ds && deletedIn(item, ds)
  }

  const isOwnDelete = (id: Y.ID) => deletes.some(set => Y.isDeleted(set, id))
  const notErased = (set: DeleteSet) => where(set, id => !isOwnDelete(id))

  function removedBy(op: OpChange, base: Uint8Array, on = doc, takeOut?: Uint8Array) {
    const saved = readSnapshot(base).sv
    const removed = notErased(op.ds)
    const removedByTakeOut = takeOutRemoves(takeOut)
    return everyItem(on).some(item => deletedIn(item, removed) && (item.id.clock + item.length > (saved.get(item.id.client) ?? 0) || removedByTakeOut(item)))
  }

  function removedUnsaved(on: Y.Doc, base: Y.Snapshot, prior: Y.Snapshot) {
    return ownItems(on).some(item => item.id.clock + item.length > (prior.sv.get(item.id.client) ?? 0) && deletedIn(item, base.ds))
  }

  return {
    clients,
    deletes,
    any: () => clients.size > 0 || deletes.length > 0,
    unsaved(base) {
      const saved = base && readSnapshot(base).sv
      return [...clients].filter(client => !saved || Y.getState(doc.store, client) > (saved.get(client) ?? 0))
    },
    pastBase(base, prior, on = doc, takeOut) {
      const snapshot = readSnapshot(base)
      return [...clients].some(client => Y.getState(on.store, client) > (snapshot.sv.get(client) ?? 0))
        || deletes.some(set => anyDeleted(set, id => !Y.isDeleted(snapshot.ds, id)))
        || (!!prior && removedUnsaved(on, snapshot, readSnapshot(prior)))
        || ownItems(on).some(takeOutRemoves(takeOut))
    },
    lostAt(sv, base, edit, on = doc, takeOut, op) {
      const room = Y.decodeStateVector(sv)
      if ([...clients].some(client => Y.getState(on.store, client) > (room.get(client) ?? 0))) {
        return true
      }
      const saved = readSnapshot(base).sv
      const after = copyOf(on)
      Y.applyUpdate(after, edit)
      const removed = Y.snapshot(after).ds
      after.destroy()
      const removedByTakeOut = takeOutRemoves(takeOut)
      return ownItems(on).some(item => deletedIn(item, removed) && (item.id.clock + item.length > (saved.get(item.id.client) ?? 0) || removedByTakeOut(item)))
        || (!!op && removedBy(op, base, on, takeOut))
    },
    removedBy,
    beforeOp(op, on) {
      const undone = notErased(op.ds)
      const upTo = new Map([...op.upTo].filter(([client, clock]) => !clients.has(client) && Y.getState(on.store, client) > clock))
      const ds = Y.snapshot(on).ds
      return upTo.size || anyDeleted(undone, id => Y.isDeleted(ds, id)) ? stateBefore(on, undone, upTo) : on
    },
    isOwnDelete,
    removedIn(fresh, on = doc) {
      const ds = Y.snapshot(fresh).ds
      return ownItems(on).some(item => deletedIn(item, ds))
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
