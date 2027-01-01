// Reads and combines Yjs delete sets, range by range: their ranges, the items a doc holds past a state vector, size, overlaps, unions, differences, coverage, the part of them a state vector holds, the parts another delete set holds or lacks, the copies an undo made of a part of them, the deleted items of a doc that lie inside items a delete set deletes, an op's own deletes and inserts beside the room it changed with the save and take-out its unlock carried, what either of two records of one op says it removed, or, for an op whose unlock never came, what its edit removed with what went into what it removed since, for each op a hello records between two counts, or none when it lacks any, or without that what a fresh doc deleted that an old one hadn't, with the state its save held, the deletes one save made past another as an op saved by the first, and a doc as it was without some deletes and inserts, keeping inserts that its kept items stand on.
import * as Y from 'yjs'
import { copyAt, copyOf } from './copy'

export type DeleteSet = Y.Snapshot['ds']

type DeleteItem = { clock: number, len: number }

export const rangesOf = (set: DeleteSet): Map<number, DeleteItem[]> => set.clients

export function holds(set: DeleteSet, client: number, { clock, len }: DeleteItem) {
  return (rangesOf(set).get(client) ?? []).some(item => item.clock <= clock && item.clock + item.len >= clock + len)
}

export function covers(snapshot: Y.Snapshot, set: DeleteSet) {
  return [...rangesOf(set)].every(([client, items]) => items.every(item => holds(snapshot.ds, client, item)))
}

export function ofClients(set: DeleteSet, clients: readonly number[]): DeleteSet {
  const kept = Y.createDeleteSet()
  clients.forEach(client => rangesOf(set).has(client) && rangesOf(kept).set(client, rangesOf(set).get(client)!))
  return kept
}

export function overlap(set: DeleteSet, other: DeleteSet): DeleteSet {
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

const inOrder = (items: DeleteItem[]) => [...items].sort((one, other) => one.clock - other.clock)

export function below(set: DeleteSet, sv: ReadonlyMap<number, number>): DeleteSet {
  const held = Y.createDeleteSet()
  rangesOf(set).forEach((items, client) => {
    const reach = sv.get(client) ?? 0
    const kept = items.flatMap(({ clock, len }) => clock < reach ? [{ clock, len: Math.min(len, reach - clock) }] : [])
    kept.length && rangesOf(held).set(client, kept)
  })
  return held
}

export function copiesOf(copies: readonly number[], set: DeleteSet): DeleteSet {
  const made = new Map<number, DeleteItem[]>()
  for (let at = 0; at + 4 < copies.length; at += 5) {
    const [client, clock, len, copyClient, copyClock] = copies.slice(at, at + 5) as [number, number, number, number, number]
    const original = Y.createDeleteSet()
    rangesOf(original).set(client, [{ clock, len }])
    rangesOf(overlap(original, set)).get(client)?.forEach(part => made.set(copyClient, [...made.get(copyClient) ?? [], { clock: copyClock + part.clock - clock, len: part.len }]))
  }
  const merged = Y.createDeleteSet()
  made.forEach((items, client) => rangesOf(merged).set(client, inOrder(items)))
  return merged
}

export function typedPast(doc: Y.Doc, sv: ReadonlyMap<number, number>): DeleteSet {
  const past = Y.createDeleteSet()
  Y.decodeStateVector(Y.encodeStateVector(doc)).forEach((clock, client) => {
    const from = sv.get(client) ?? 0
    clock > from && rangesOf(past).set(client, [{ clock: from, len: clock - from }])
  })
  return past
}

export const sizeOf = (set: DeleteSet) => [...rangesOf(set).values()].reduce((all, items) => items.reduce((sum, { len }) => sum + len, all), 0)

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

export function union(sets: readonly DeleteSet[]): DeleteSet {
  const all = Y.createDeleteSet()
  sets.forEach(set => rangesOf(set).forEach((items, client) => rangesOf(all).set(client, [...rangesOf(all).get(client) ?? [], ...items])))
  return normal(all)
}

export function minus(set: DeleteSet, other: DeleteSet): DeleteSet {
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

function under(item: Y.Item, ds: DeleteSet) {
  for (let at = (item.parent as Y.AbstractType<unknown>)._item; at; at = (at.parent as Y.AbstractType<unknown>)._item) {
    if (deletedIn(at, ds)) {
      return true
    }
  }
  return false
}

export function deletedUnder(doc: Y.Doc, ds: DeleteSet): DeleteSet {
  const found = Y.createDeleteSet()
  rangesOf(ds).size && doc.store.clients.forEach((structs, client) => {
    const runs = structs.filter((struct): struct is Y.Item => struct instanceof Y.Item && struct.deleted && under(struct, ds)).map(item => ({ clock: item.id.clock, len: item.length }))
    runs.length && rangesOf(found).set(client, runs)
  })
  return normal(found)
}

export const heldIn = (set: DeleteSet, ds: DeleteSet): DeleteSet => overlap(normal(set), normal(ds))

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

function stateVectorOf(bytes: Uint8Array) {
  try {
    return Y.decodeStateVector(bytes)
  }
  catch {
    return new Map<number, number>()
  }
}

export function removedByEither(one: Uint8Array, other: Uint8Array) {
  return Y.encodeSnapshot(Y.createSnapshot(union([snapshotOf(one).ds, snapshotOf(other).ds]), new Map()))
}

export function opUnheard(old: Y.Doc, fresh: Y.Doc, { saved, removed }: { saved: Uint8Array, removed?: Uint8Array }): OpChange {
  const was = Y.snapshot(old).ds
  const own = removed && snapshotOf(removed).ds
  const ds = own ? union([own, minus(deletedUnder(fresh, own), was)]) : minus(Y.snapshot(fresh).ds, was)
  return { ds, before: was, upTo: new Map(), saved: stateVectorOf(saved), takeOut: Y.createDeleteSet() }
}

export function opsUnheard(old: Y.Doc, fresh: Y.Doc, ran: readonly { ops: number, saved: Uint8Array, removed?: Uint8Array }[], after: number, upTo: number): OpChange[] | undefined {
  const unheard = ran.filter(one => one.ops > after && one.ops <= upTo)
  return new Set(unheard.map(one => one.ops)).size === upTo - after ? unheard.map(one => opUnheard(old, fresh, one)) : undefined
}

export function opBetween(was: Uint8Array | undefined, now: Uint8Array): OpChange {
  const before = snapshotOf(was)
  return { ds: minus(snapshotOf(now).ds, before.ds), before: before.ds, upTo: new Map(), saved: before.sv, takeOut: Y.createDeleteSet() }
}

export function stateBefore(doc: Y.Doc, undone: DeleteSet, upTo: ReadonlyMap<number, number>) {
  const origin = copyOf(doc)
  const now = Y.snapshot(origin)
  const caps = new Map(upTo)
  for (;;) {
    const sv = new Map([...now.sv].map(([client, clock]) => [client, Math.min(clock, caps.get(client) ?? clock)]))
    const before = copyAt(origin, Y.createSnapshot(minus(below(now.ds, sv), undone), sv))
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
