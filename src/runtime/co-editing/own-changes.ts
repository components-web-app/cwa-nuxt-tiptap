// Records what a window's own transactions did to a text's document, every clientID it typed under, every delete it made and the inserts of its undos and of its rewrites that deleted words too, takes on another join's as its own, keeping only the deletes its document holds, and tells which of those IDs hold words a save lacks, the newest that one join may name beside its fresh one, with the ID the document is typed under while there is room, whether a save's snapshot lacks any of it, deletes words it had not saved before the op, holds words an op's take-out removed, whether it inserted words past a fresh doc by an undo or by rewriting words that doc holds deleted, or holds words that ops removed, by their own deletes or inside what those deleted, that the window hadn't erased itself, no check had judged already, and that each op's save lacked or its take-out removed, in that document or a copy of it, and which those words are, and gives that document as it was before those ops, keeping what each check judged, a rejoin's message judging every word of it a fresh join had deleted, and which those are.
import * as Y from 'yjs'
import { copyOf } from './copy'
import { KEEP_ORIGIN } from './keep-onto'
import { MAX_EDITOR_IDS } from './shared-text'
import { anyDeleted, below, deletedIn, deletedUnder, heldIn, minus, overlap, rangesOf, stateBefore, union } from './delete-sets'
import type { DeleteSet, OpChange } from './delete-sets'

function readSnapshot(base: Uint8Array) {
  try {
    return Y.decodeSnapshot(base)
  }
  catch {
    return Y.emptySnapshot
  }
}

interface Rewrite { client: number, from: number, to: number, ds: DeleteSet, undo: boolean }

export interface OwnChanges {
  clients: ReadonlySet<number>
  deletes: readonly DeleteSet[]
  any: () => boolean
  unsaved: (base?: Uint8Array) => number[]
  pastBase: (base: Uint8Array, prior?: Uint8Array, on?: Y.Doc, takeOut?: Uint8Array) => boolean
  lostAt: (sv: Uint8Array, base: Uint8Array, edit: Uint8Array, on?: Y.Doc, takeOut?: Uint8Array, ops?: readonly OpChange[]) => boolean
  removedBy: (ops: readonly OpChange[], on?: Y.Doc) => boolean
  lostBy: (ops: readonly OpChange[], on?: Y.Doc) => DeleteSet
  beforeOp: (ops: readonly OpChange[], on: Y.Doc) => Y.Doc
  isOwnDelete: (id: Y.ID) => boolean
  rewrites: readonly Rewrite[]
  rewroteIn: (fresh: Y.Doc) => boolean
  removedIn: (fresh: Y.Doc, on?: Y.Doc) => boolean
  judged: (ops: readonly OpChange[], on: Y.Doc) => void
  lostIn: (fresh: Y.Doc, on: Y.Doc) => DeleteSet
  shownIn: (fresh: Y.Doc, on: Y.Doc) => void
  adopt: (from: OwnChanges) => void
  judgedSet: () => DeleteSet
  stop: () => void
}

export function writtenUnder(own: Pick<OwnChanges, 'unsaved'>, doc: Y.Doc, base?: Uint8Array) {
  const unsaved = own.unsaved(base)
  return unsaved.includes(doc.clientID) || unsaved.length >= MAX_EDITOR_IDS - 1 ? unsaved : [...unsaved, doc.clientID]
}

export function ownChanges(doc: Y.Doc, fromRoom: (origin: unknown) => boolean): OwnChanges {
  const clients = new Set<number>()
  const deletes: DeleteSet[] = []
  const rewrites: Rewrite[] = []
  const own = (transaction: Y.Transaction) => (transaction.local || transaction.origin === KEEP_ORIGIN) && !fromRoom(transaction.origin)
  const after = (transaction: Y.Transaction) => {
    if (own(transaction)) {
      clients.add(doc.clientID)
      transaction.deleteSet.clients.size && deletes.push(transaction.deleteSet)
      const rewrite = { client: doc.clientID, from: transaction.beforeState.get(doc.clientID) ?? 0, to: transaction.afterState.get(doc.clientID) ?? 0, ds: transaction.deleteSet, undo: transaction.origin instanceof Y.UndoManager }
      rewrite.to > rewrite.from && (rewrite.undo || transaction.deleteSet.clients.size) && rewrites.push(rewrite)
    }
  }
  doc.on('afterTransaction', after)

  const everyItem = (on: Y.Doc) => [...clients].flatMap(client => (on.store.clients.get(client) ?? []).filter((struct): struct is Y.Item => struct instanceof Y.Item))
  const ownItems = (on: Y.Doc) => everyItem(on).filter(item => !item.deleted)

  function takeOutRemoves(takeOut: Uint8Array | undefined) {
    const ds = takeOut && readSnapshot(takeOut).ds
    return (item: Y.Item) => !!ds && deletedIn(item, ds)
  }

  let erasedSet = Y.createDeleteSet()
  let erasedCount = 0
  const erased = () => {
    if (erasedCount !== deletes.length) {
      erasedSet = union(deletes)
      erasedCount = deletes.length
    }
    return erasedSet
  }
  const isOwnDelete = (id: Y.ID) => Y.isDeleted(erased(), id)
  let judgedSet = Y.createDeleteSet()
  const removedOn = (op: OpChange, on: Y.Doc) => minus(union([op.ds, minus(deletedUnder(on, op.ds), op.before)]), union([erased(), judgedSet]))

  function removedBy(ops: readonly OpChange[], on = doc) {
    return ops.some((op) => {
      const removed = removedOn(op, on)
      return everyItem(on).some(item => deletedIn(item, removed) && (item.id.clock + item.length > (op.saved.get(item.id.client) ?? 0) || deletedIn(item, op.takeOut)))
    })
  }

  function lostBy(ops: readonly OpChange[], on = doc) {
    const mine = Y.createDeleteSet()
    clients.forEach(client => Y.getState(on.store, client) && rangesOf(mine).set(client, [{ clock: 0, len: Y.getState(on.store, client) }]))
    const lostTo = (op: OpChange) => {
      const removed = overlap(removedOn(op, on), mine)
      return minus(removed, minus(below(removed, op.saved), op.takeOut))
    }
    return union(ops.map(lostTo))
  }

  function lostIn(fresh: Y.Doc, on: Y.Doc) {
    const mine = Y.createDeleteSet()
    ownItems(on).forEach(item => rangesOf(mine).set(item.id.client, [...rangesOf(mine).get(item.id.client) ?? [], { clock: item.id.clock, len: item.length }]))
    return overlap(union([mine]), Y.snapshot(fresh).ds)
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
      return [...clients].filter(client => !saved || Y.getState(doc.store, client) > (saved.get(client) ?? 0)).slice(1 - MAX_EDITOR_IDS)
    },
    pastBase(base, prior, on = doc, takeOut) {
      const snapshot = readSnapshot(base)
      return [...clients].some(client => Y.getState(on.store, client) > (snapshot.sv.get(client) ?? 0))
        || deletes.some(set => anyDeleted(set, id => !Y.isDeleted(snapshot.ds, id)))
        || (!!prior && removedUnsaved(on, snapshot, readSnapshot(prior)))
        || ownItems(on).some(takeOutRemoves(takeOut))
    },
    lostAt(sv, base, edit, on = doc, takeOut, ops) {
      const room = Y.decodeStateVector(sv)
      if ([...clients].some(client => Y.getState(on.store, client) > (room.get(client) ?? 0))) {
        return true
      }
      const saved = readSnapshot(base).sv
      const after = copyOf(on, edit)
      const removed = minus(Y.snapshot(after).ds, judgedSet)
      after.destroy()
      const removedByTakeOut = takeOutRemoves(takeOut)
      return ownItems(on).some(item => deletedIn(item, removed) && (item.id.clock + item.length > (saved.get(item.id.client) ?? 0) || removedByTakeOut(item)))
        || (!!ops && removedBy(ops, on))
    },
    removedBy,
    lostBy,
    beforeOp(ops, on) {
      const undone = union(ops.map(op => removedOn(op, on)))
      const upTo = new Map<number, number>()
      ops.forEach(op => op.upTo.forEach((clock, client) => {
        !clients.has(client) && Y.getState(on.store, client) > clock && upTo.set(client, Math.min(clock, upTo.get(client) ?? clock))
      }))
      return upTo.size || rangesOf(overlap(undone, Y.snapshot(on).ds)).size ? stateBefore(on, undone, upTo) : on
    },
    isOwnDelete,
    rewrites,
    rewroteIn(fresh) {
      const ds = Y.snapshot(fresh).ds
      const deletedThere = (id: Y.ID) => Y.isDeleted(ds, id)
      return rewrites.some(({ client, to, ds: deleted, undo }) => to > Y.getState(fresh.store, client) && (undo || anyDeleted(deleted, deletedThere)))
    },
    judgedSet: () => judgedSet,
    removedIn(fresh, on = doc) {
      const ds = Y.snapshot(fresh).ds
      return ownItems(on).some(item => deletedIn(item, ds))
    },
    judged(ops, on) {
      judgedSet = union([judgedSet, ...ops.map(op => removedOn(op, on))])
    },
    lostIn,
    shownIn(fresh, on) {
      judgedSet = union([judgedSet, lostIn(fresh, on)])
    },
    adopt(from) {
      from.clients.forEach(client => clients.add(client))
      rewrites.push(...from.rewrites)
      judgedSet = union([judgedSet, from.judgedSet()])
      const ds = Y.snapshot(doc).ds
      deletes.push(...from.deletes.map(set => heldIn(set, ds)).filter(set => set.clients.size))
    },
    stop() {
      doc.off('afterTransaction', after)
    },
  }
}
