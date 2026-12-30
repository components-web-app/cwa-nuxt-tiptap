// Puts a window's own changes past a fresh join onto a copy of that join: its own typing and own erasing as one update, whether that changes anything, and whether any of it can't go in as typed, by waiting for items the copy lacks, landing deleted, coming from an undo or a rewrite of words the fresh doc holds deleted, or being own words ops removed.
import * as Y from 'yjs'
import { copyAt, copyOf } from './copy'
import { anyDeleted, overlap, union } from './delete-sets'
import type { OpChange } from './delete-sets'
import type { OwnChanges } from './own-changes'

export interface Rebased { onto: Y.Doc, own?: Uint8Array, unplaced: boolean }

function idsFrom(struct: Y.Item | Y.GC | Y.Skip, from: number) {
  const ids: Y.ID[] = []
  for (let clock = Math.max(struct.id.clock, from); struct instanceof Y.Item && clock < struct.id.clock + struct.length; clock++) {
    ids.push(Y.createID(struct.id.client, clock))
  }
  return ids
}

function ownPast(onto: Y.Doc, fresh: Y.Doc, own: OwnChanges) {
  const past = (client: number) => (onto.store.clients.get(client) ?? []).flatMap(struct => idsFrom(struct, Y.getState(fresh.store, client)))
  return [...own.clients].flatMap(past)
}

export function rebase({ last, fresh, own, ops = [] }: { last: Y.Doc, fresh: Y.Doc, own: OwnChanges, ops?: readonly OpChange[] }): Rebased {
  const now = Y.snapshot(last)
  const mine = copyAt(last, Y.createSnapshot(overlap(now.ds, union(own.deletes)), now.sv))
  const target = new Map([...now.sv].map(([client, clock]) => [client, own.clients.has(client) ? Math.min(clock, Y.getState(fresh.store, client)) : clock]))
  const update = Y.encodeStateAsUpdate(mine, Y.encodeStateVector(target))
  mine.destroy()
  const onto = copyOf(fresh, update)
  const ontoDs = Y.snapshot(onto).ds
  const freshDs = Y.snapshot(fresh).ds
  const typed = ownPast(onto, fresh, own)
  const unplaced = !!onto.store.pendingStructs || !!onto.store.pendingDs
    || typed.some(id => Y.isDeleted(ontoDs, id) && !own.isOwnDelete(id))
    || own.rewroteIn(fresh)
    || own.removedBy(ops, last)
  const changed = typed.some(id => !Y.isDeleted(ontoDs, id))
    || anyDeleted(Y.decodeUpdate(update).ds, id => id.clock < Y.getState(fresh.store, id.client) && !Y.isDeleted(freshDs, id))
  return { onto, ...(changed && { own: update }), unplaced }
}
