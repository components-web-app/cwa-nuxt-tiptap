// Reads and combines Yjs delete sets: their ranges, overlaps, coverage, and the parts another delete set holds or lacks.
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
