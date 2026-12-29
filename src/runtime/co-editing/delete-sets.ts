// Reads and combines Yjs delete sets: their ranges, overlaps, coverage, the parts another delete set holds or lacks, an op's own deletes and inserts beside the room it changed, and a doc as it was without some deletes and inserts.
import * as Y from 'yjs'
import { copyOf } from './copy'

export type DeleteSet = Y.Snapshot['ds']

type DeleteItem = { clock: number, len: number }

export const rangesOf = (set: DeleteSet): Map<number, DeleteItem[]> => set.clients

export function holds(set: DeleteSet, client: number, { clock, len }: DeleteItem) {
  return (rangesOf(set).get(client) ?? []).some(item => item.clock <= clock && item.clock + item.len >= clock + len)
}

export function covers(snapshot: Y.Snapshot, set: DeleteSet) {
  return [...rangesOf(set)].every(([client, items]) => items.every(item => holds(snapshot.ds, client, item)))
}

export function ofClients(set: DeleteSet, clients: readonly number[]) {
  const kept = Y.createDeleteSet()
  clients.forEach(client => rangesOf(set).has(client) && rangesOf(kept).set(client, rangesOf(set).get(client)!))
  return kept
}

export function overlap(set: DeleteSet, other: DeleteSet) {
  const both = Y.createDeleteSet()
  rangesOf(set).forEach((items, client) => {
    const shared = items.flatMap(({ clock, len }) => (rangesOf(other).get(client) ?? []).flatMap((item) => {
      const from = Math.max(clock, item.clock)
      const to = Math.min(clock + len, item.clock + item.len)
      return to > from ? [{ clock: from, len: to - from }] : []
    }))
    shared.length && rangesOf(both).set(client, shared)
  })
  return both
}

export function insertsWithin(snapshot: Y.Snapshot, item: { insertions: DeleteSet }) {
  return [...rangesOf(item.insertions)].every(([client, items]) => items.every(({ clock, len }) => (snapshot.sv.get(client) ?? 0) >= clock + len))
}

export function anyDeleted(set: DeleteSet, found: (id: Y.ID) => boolean) {
  return [...rangesOf(set)].some(([client, ranges]) => ranges.some(({ clock, len }) => {
    for (let at = clock; at < clock + len; at++) {
      if (found(Y.createID(client, at))) {
        return true
      }
    }
    return false
  }))
}

export function where(set: DeleteSet, keep: (id: Y.ID) => boolean) {
  const kept = Y.createDeleteSet()
  rangesOf(set).forEach((ranges, client) => {
    const runs: DeleteItem[] = []
    ranges.forEach(({ clock, len }) => {
      for (let at = clock; at < clock + len; at++) {
        const last = runs.at(-1)
        keep(Y.createID(client, at)) && (last && last.clock + last.len === at ? last.len++ : runs.push({ clock: at, len: 1 }))
      }
    })
    runs.length && rangesOf(kept).set(client, runs)
  })
  return kept
}

export const heldIn = (set: DeleteSet, ds: DeleteSet) => where(set, id => Y.isDeleted(ds, id))

export const lackedBy = (set: DeleteSet, ds: DeleteSet) => where(set, id => !Y.isDeleted(ds, id))

export interface OpChange { ds: DeleteSet, upTo: Map<number, number> }

export function opChangeOf(edit: Uint8Array, prior: Uint8Array): OpChange {
  try {
    const before = Y.decodeSnapshot(prior)
    const inserted = [...Y.parseUpdateMeta(edit).to].filter(([client, clock]) => clock > (before.sv.get(client) ?? 0))
    return { ds: lackedBy(Y.decodeUpdate(edit).ds, before.ds), upTo: new Map(inserted.map(([client]) => [client, before.sv.get(client) ?? 0])) }
  }
  catch {
    return { ds: Y.createDeleteSet(), upTo: new Map() }
  }
}

export function bothOps(one: OpChange | undefined, other: OpChange | undefined): OpChange | undefined {
  if (!one || !other) {
    return one ?? other
  }
  const upTo = new Map(one.upTo)
  other.upTo.forEach((clock, client) => upTo.set(client, Math.min(clock, upTo.get(client) ?? clock)))
  return { ds: Y.mergeDeleteSets([one.ds, other.ds]), upTo }
}

export function stateBefore(doc: Y.Doc, undone: DeleteSet, upTo: ReadonlyMap<number, number>) {
  const origin = copyOf(doc)
  const now = Y.snapshot(origin)
  const sv = new Map([...now.sv].map(([client, clock]) => [client, Math.min(clock, upTo.get(client) ?? clock)]))
  const ds = where(now.ds, id => id.clock < (sv.get(id.client) ?? 0) && !Y.isDeleted(undone, id))
  const before = Y.createDocFromSnapshot(origin, Y.createSnapshot(ds, sv), new Y.Doc({ gc: false }))
  origin.destroy()
  return before
}

export function deletedIn(item: Y.Item, ds: DeleteSet) {
  for (let clock = item.id.clock; clock < item.id.clock + item.length; clock++) {
    if (Y.isDeleted(ds, Y.createID(item.id.client, clock))) {
      return true
    }
  }
  return false
}
