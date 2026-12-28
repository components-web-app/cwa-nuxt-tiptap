// Reads and combines Yjs delete sets: their ranges, size, overlaps, differences, coverage, the part of them a state vector holds, the parts another delete set holds or lacks, and the copies an undo made of a part of them.
import * as Y from 'yjs'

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

const inOrder = (items: DeleteItem[]) => [...items].sort((one, other) => one.clock - other.clock)

export function minus(set: DeleteSet, other: DeleteSet) {
  const left = Y.createDeleteSet()
  rangesOf(set).forEach((items, client) => {
    const cuts = inOrder(rangesOf(other).get(client) ?? [])
    const kept = inOrder(items).flatMap(({ clock, len }) => {
      const runs: DeleteItem[] = []
      let from = clock
      for (const cut of cuts) {
        if (cut.clock < clock + len && cut.clock + cut.len > from) {
          cut.clock > from && runs.push({ clock: from, len: cut.clock - from })
          from = Math.max(from, cut.clock + cut.len)
        }
      }
      from < clock + len && runs.push({ clock: from, len: clock + len - from })
      return runs
    })
    kept.length && rangesOf(left).set(client, kept)
  })
  return left
}

export function below(set: DeleteSet, sv: Map<number, number>) {
  const held = Y.createDeleteSet()
  rangesOf(set).forEach((items, client) => {
    const reach = sv.get(client) ?? 0
    const kept = items.flatMap(({ clock, len }) => clock < reach ? [{ clock, len: Math.min(len, reach - clock) }] : [])
    kept.length && rangesOf(held).set(client, kept)
  })
  return held
}

export function copiesOf(copies: readonly number[], set: DeleteSet) {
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

function partOf(set: DeleteSet, ds: DeleteSet, held: boolean) {
  const kept = Y.createDeleteSet()
  rangesOf(set).forEach((ranges, client) => {
    const runs: DeleteItem[] = []
    ranges.forEach(({ clock, len }) => {
      for (let at = clock; at < clock + len; at++) {
        const last = runs.at(-1)
        Y.isDeleted(ds, Y.createID(client, at)) === held && (last && last.clock + last.len === at ? last.len++ : runs.push({ clock: at, len: 1 }))
      }
    })
    runs.length && rangesOf(kept).set(client, runs)
  })
  return kept
}

export const heldIn = (set: DeleteSet, ds: DeleteSet) => partOf(set, ds, true)

export const lackedBy = (set: DeleteSet, ds: DeleteSet) => partOf(set, ds, false)

export function deletedIn(item: Y.Item, ds: DeleteSet) {
  for (let clock = item.id.clock; clock < item.id.clock + item.length; clock++) {
    if (Y.isDeleted(ds, Y.createID(item.id.client, clock))) {
      return true
    }
  }
  return false
}
