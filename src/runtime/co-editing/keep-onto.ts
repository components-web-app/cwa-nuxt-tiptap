// Keep mine as the window's own typing: the text its message's words go onto, fixed as the message shows, as the words' state with the own words an op took out that no save held hidden, or none when any of those can't show in their place, and, at Keep mine, one local transaction on the live doc, worked out on a copy first, that puts in any own update the room never got under its own IDs and, under the editor's own ID after its last clock, only what the words have that the text they go onto lacks, touching nothing anyone typed or erased since nor the words an earlier Keep mine put back, or nothing at all when the text lacks what they stand on, any of it would land deleted, or the own update needs an editor ID the join doesn't name.
import * as Y from 'yjs'
import { copyAt, copyOf } from './copy'
import { anyDeleted, minus, overlap, rangesOf, union } from './delete-sets'
import type { DeleteSet } from './delete-sets'

export type Place = (into: Y.Doc, words: Y.Doc) => void

export interface Keeping { words: Y.Doc, onto: Y.Snapshot, own?: Uint8Array }

export interface KeepDeps { place: Place, mine: ReadonlySet<number>, named: ReadonlySet<number> }

const KEEP_ORIGIN = Symbol('cwa:keep')

const pending = (doc: Y.Doc) => !!doc.store.pendingStructs || !!doc.store.pendingDs

function idsOf(struct: Y.Item | Y.GC | Y.Skip) {
  return struct instanceof Y.Item ? Array.from({ length: struct.length }, (_, at) => Y.createID(struct.id.client, struct.id.clock + at)) : []
}

export function shownOnto(source: Y.Doc, lost: DeleteSet): { words: Y.Doc, onto?: Y.Snapshot } {
  const now = Y.snapshot(source)
  const words = rangesOf(overlap(lost, now.ds)).size ? copyAt(source, Y.createSnapshot(minus(now.ds, lost), now.sv)) : source
  const shown = Y.snapshot(words).ds
  const hidden = (id: Y.ID) => id.clock >= Y.getState(words.store, id.client) || Y.isDeleted(shown, id)
  return anyDeleted(lost, hidden) ? { words } : { words, onto: Y.createSnapshot(union([shown, lost]), now.sv) }
}

function ontoNow(room: Y.Doc, onto: Y.Snapshot, editor: number, mine: ReadonlySet<number>) {
  const sv = new Map(onto.sv)
  mine.forEach(client => client !== editor && sv.has(client) && sv.set(client, Math.min(sv.get(client)!, Y.getState(room.store, client))))
  const typed = onto.sv.get(editor) ?? 0
  const state = Y.getState(room.store, editor)
  const putBack = Y.createDeleteSet()
  state > typed && rangesOf(putBack).set(editor, [{ clock: typed, len: state - typed }])
  sv.set(editor, state)
  const held = [...sv].every(([client, clock]) => Y.getState(room.store, client) >= clock)
  return held ? Y.createSnapshot(union([onto.ds, putBack]), sv) : undefined
}

function typedOnto(room: Y.Doc, { words, onto }: Keeping, editor: number, { place, mine }: KeepDeps) {
  const at = ontoNow(room, onto, editor, mine)
  const copy = at && copyAt(room, at)
  if (!copy || pending(copy)) {
    copy?.destroy()
    return undefined
  }
  const updates: Uint8Array[] = []
  const take = (update: Uint8Array) => updates.push(update)
  copy.clientID = editor
  copy.on('update', take)
  place(copy, words)
  copy.destroy()
  return { update: updates.length ? Y.mergeUpdates(updates) : undefined }
}

function lands(after: Y.Doc, update: Uint8Array, from: Y.Doc) {
  const { structs, ds } = Y.decodeUpdate(update)
  const now = Y.snapshot(after).ds
  const deleted = (id: Y.ID) => id.clock >= Y.getState(from.store, id.client) && !Y.isDeleted(ds, id) && Y.isDeleted(now, id)
  return !structs.flatMap(idsOf).some(deleted)
}

function namedFor(live: Y.Doc, own: Uint8Array, named: ReadonlySet<number>) {
  const added = Y.decodeUpdate(own).structs.filter(struct => struct.id.clock + struct.length > Y.getState(live.store, struct.id.client))
  return added.every(struct => struct.id.client === live.clientID || named.has(struct.id.client))
}

function worked(live: Y.Doc, room: Y.Doc, keeping: Keeping, deps: KeepDeps) {
  if (pending(room) || (keeping.own && !namedFor(live, keeping.own, deps.named))) {
    return undefined
  }
  const typed = typedOnto(room, keeping, live.clientID, deps)
  const after = typed && copyOf(room, ...typed.update ? [typed.update] : [])
  const placed = !!after && !pending(after) && (!typed!.update || lands(after, typed!.update, room)) && (!keeping.own || lands(after, keeping.own, live))
  after?.destroy()
  return placed ? typed : undefined
}

export function keepInto(live: Y.Doc, keeping: Keeping, deps: KeepDeps) {
  const room = copyOf(live, ...keeping.own ? [keeping.own] : [])
  const typed = worked(live, room, keeping, deps)
  room.destroy()
  if (!typed) {
    return false
  }
  const { own } = keeping
  const put = (transaction: Y.Transaction) => {
    own && Y.applyUpdate(live, own)
    typed.update && Y.applyUpdate(live, typed.update)
    transaction.local = true
  }
  ;(own || typed.update) && live.transact(put, KEEP_ORIGIN)
  return true
}
