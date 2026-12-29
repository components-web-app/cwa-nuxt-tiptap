// Reads and combines Yjs delete sets, range by range: their ranges, overlaps, unions, coverage, the parts another delete set holds or lacks, the deleted items of a doc that lie inside items a delete set deletes, an op's own deletes and inserts beside the room it changed with the save and take-out its unlock carried, and a doc as it was without some deletes and inserts, keeping inserts that its kept items stand on.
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

function normal(set: DeleteSet) {
  const sorted = Y.createDeleteSet()
  rangesOf(set).forEach((items, client) => {
    const runs: DeleteItem[] = []
    items.map(({ clock, len }) => ({ clock, len })).sort((one, other) => one.clock - other.clock).forEach((item) => {
      const last = runs.at(-1)
      last && last.clock + last.len >= item.clock ? last.len = Math.max(last.len, item.clock + item.len - last.clock) : runs.push(item)
    })
    runs.length && rangesOf(sorted).set(client, runs)
  })
  return sorted
}

export function union(sets: readonly DeleteSet[]) {
  const all = Y.createDeleteSet()
  sets.forEach(set => rangesOf(set).forEach((items, client) => rangesOf(all).set(client, [...rangesOf(all).get(client) ?? [], ...items])))
  return normal(all)
}

export function minus(set: DeleteSet, other: DeleteSet) {
  const left = Y.createDeleteSet()
  const cuts = normal(other)
  rangesOf(normal(set)).forEach((items, client) => {
    const across = rangesOf(cuts).get(client) ?? []
    const runs: DeleteItem[] = []
    let first = 0
    items.forEach(({ clock, len }) => {
      let from = clock
      const to = clock + len
      while (first < across.length && across[first]!.clock + across[first]!.len <= from) {
        first++
      }
      for (let at = first; from < to && at < across.length && across[at]!.clock < to; at++) {
        across[at]!.clock > from && runs.push({ clock: from, len: across[at]!.clock - from })
        from = Math.max(from, across[at]!.clock + across[at]!.len)
      }
      from < to && runs.push({ clock: from, len: to - from })
    })
    runs.length && rangesOf(left).set(client, runs)
  })
  return left
}

function below(set: DeleteSet, sv: ReadonlyMap<number, number>) {
  const kept = Y.createDeleteSet()
  rangesOf(set).forEach((items, client) => {
    const end = sv.get(client) ?? 0
    const runs = items.filter(({ clock }) => clock < end).map(({ clock, len }) => ({ clock, len: Math.min(len, end - clock) }))
    runs.length && rangesOf(kept).set(client, runs)
  })
  return kept
}

function under(item: Y.Item, ds: DeleteSet) {
  for (let at = (item.parent as Y.AbstractType<unknown>)._item; at; at = (at.parent as Y.AbstractType<unknown>)._item) {
    if (deletedIn(at, ds)) {
      return true
    }
  }
  return false
}

export function deletedUnder(doc: Y.Doc, ds: DeleteSet) {
  const found = Y.createDeleteSet()
  rangesOf(ds).size && doc.store.clients.forEach((structs, client) => {
    const runs = structs.filter((struct): struct is Y.Item => struct instanceof Y.Item && struct.deleted && under(struct, ds)).map(item => ({ clock: item.id.clock, len: item.length }))
    runs.length && rangesOf(found).set(client, runs)
  })
  return normal(found)
}

export const heldIn = (set: DeleteSet, ds: DeleteSet) => overlap(normal(set), normal(ds))

export const lackedBy = minus

export interface OpChange { ds: DeleteSet, before: DeleteSet, upTo: Map<number, number>, saved: Map<number, number>, takeOut: DeleteSet }

function snapshotOf(bytes: Uint8Array | undefined) {
  try {
    return bytes ? Y.decodeSnapshot(bytes) : Y.emptySnapshot
  }
  catch {
    return Y.emptySnapshot
  }
}

export function opChangeOf({ edit, prior, base, takeOut }: { edit: Uint8Array, prior: Uint8Array, base: Uint8Array, takeOut?: Uint8Array }): OpChange {
  const saved = snapshotOf(base).sv
  const taken = snapshotOf(takeOut).ds
  try {
    const before = Y.decodeSnapshot(prior)
    const inserted = [...Y.parseUpdateMeta(edit).to].filter(([client, clock]) => clock > (before.sv.get(client) ?? 0))
    return { ds: minus(Y.decodeUpdate(edit).ds, before.ds), before: before.ds, upTo: new Map(inserted.map(([client]) => [client, before.sv.get(client) ?? 0])), saved, takeOut: taken }
  }
  catch {
    return { ds: Y.createDeleteSet(), before: Y.createDeleteSet(), upTo: new Map(), saved, takeOut: taken }
  }
}

export function stateBefore(doc: Y.Doc, undone: DeleteSet, upTo: ReadonlyMap<number, number>) {
  const origin = copyOf(doc)
  const now = Y.snapshot(origin)
  const caps = new Map(upTo)
  for (;;) {
    const sv = new Map([...now.sv].map(([client, clock]) => [client, Math.min(clock, caps.get(client) ?? clock)]))
    const before = Y.createDocFromSnapshot(origin, Y.createSnapshot(minus(below(now.ds, sv), undone), sv), new Y.Doc({ gc: false }))
    const capped = [...before.store.pendingStructs?.missing.keys() ?? []].filter(client => caps.delete(client))
    if (!capped.length) {
      origin.destroy()
      return before
    }
    before.destroy()
  }
}

export function deletedIn(item: Y.Item, ds: DeleteSet) {
  for (let clock = item.id.clock; clock < item.id.clock + item.length; clock++) {
    if (Y.isDeleted(ds, Y.createID(item.id.client, clock))) {
      return true
    }
  }
  return false
}
