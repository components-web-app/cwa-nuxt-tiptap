// Keeps, for each connection a relay holds, what it changed since a save covered it: every client id it typed with, and of a connection that came back the words already in the room under the IDs its grants verify past the last save its relay knows for that room, at once or once one is heard, and only those past each later one heard, until a save or a later base holds them, telling the owner when a base narrows them, what its own transactions took out of this server's copy, what else its updates erased, and its undo stack, each only of what the update check accepted from it, given as its credit with a count that rises at every send each time it changes anything, from which a refusal builds the update that takes its unsaved changes back out of a copy, those words from before it came back included, with that copy's snapshot, the change the take-out makes, and which item each one it puts back copies.
import * as Y from 'yjs'
import { covers, insertsWithin, ofClients, overlap, rangesOf } from '../../co-editing/delete-sets'
import type { DeleteSet } from '../../co-editing/delete-sets'
import { forkOf } from '../text/fork'
import { changeOf } from './contributors'
import type { Accepted } from '../text/update-guard'

interface Typist {
  conn: string
  room: string
  doc: Y.Doc
  typed: Map<number, number>
  deleted: DeleteSet[]
  erased: DeleteSet[]
  undo: Y.UndoManager
  claimed: boolean
  seq: number
  ids: ReadonlySet<number>
  based: boolean
  earlier: Map<number, { clock: number, len: number }>
}

export type ConnectionOf = (origin: unknown) => { id: string, accepted?: Accepted } | undefined

const NOTHING: Accepted = { clients: [], deletes: Y.createDeleteSet(), synced: false }

function copiesIn(doc: Y.Doc, putBack: DeleteSet) {
  const copies: number[] = []
  rangesOf(putBack).forEach((ranges, client) => ranges.forEach(({ clock, len }) => {
    for (let at = clock; at < clock + len && at < Y.getState(doc.store, client);) {
      const item = Y.getItem(doc.store, Y.createID(client, at))
      const end = Math.min(item.id.clock + item.length, clock + len)
      item instanceof Y.Item && item.redone && copies.push(client, at, end - at, item.redone.client, item.redone.clock + at - item.id.clock)
      at = end
    }
  }))
  return copies
}

export function createTypists({ connectionOf, claim }: { connectionOf: ConnectionOf, claim: (conn: string, room: string) => void }) {
  const typists = new Map<string, Typist>()
  const watched = new WeakSet<Y.Doc>()

  function changed(transaction: Y.Transaction) {
    const from = connectionOf(transaction.origin)
    const typist = from && typists.get(from.id)
    if (!typist || typist.doc !== transaction.doc) {
      return
    }
    const { clients, deletes, synced } = from.accepted ?? NOTHING
    let any = false
    transaction.afterState.forEach((clock, client) => {
      if (clients.includes(client) && clock > (transaction.beforeState.get(client) ?? 0)) {
        typist.typed.set(client, Math.max(clock, typist.typed.get(client) ?? 0))
        any = true
      }
    })
    const deleted = overlap(transaction.deleteSet, deletes)
    if (rangesOf(deleted).size) {
      typist.deleted.push(deleted)
      any = true
    }
    const erased = synced ? deleted : deletes
    rangesOf(erased).size && typist.erased.push(erased)
    any && (typist.claimed = true)
    if (any || rangesOf(erased).size) {
      claim(typist.conn, typist.room)
    }
  }

  function credit(typist: Typist, base: Uint8Array) {
    let saved: Y.Snapshot
    try {
      saved = Y.decodeSnapshot(base)
    }
    catch {
      return
    }
    typist.based = true
    const unsaved = [...typist.ids].filter(client => Y.getState(typist.doc.store, client) > (saved.sv.get(client) ?? 0))
    unsaved.forEach((client) => {
      const clock = saved.sv.get(client) ?? 0
      typist.earlier.set(client, { clock, len: Y.getState(typist.doc.store, client) - clock })
    })
    const past = unsaved.filter(client => Y.getState(typist.doc.store, client) > (typist.typed.get(client) ?? 0))
    past.forEach(client => typist.typed.set(client, Y.getState(typist.doc.store, client)))
    if (past.length) {
      typist.claimed = true
      claim(typist.conn, typist.room)
    }
  }

  function unsavedEarlier(typist: Typist, snapshot: Y.Snapshot) {
    typist.earlier.forEach(({ clock, len }, client) => {
      const from = Math.max(clock, snapshot.sv.get(client) ?? 0)
      from < clock + len ? typist.earlier.set(client, { clock: from, len: clock + len - from }) : typist.earlier.delete(client)
    })
  }

  function clear(typist: Typist, snapshot: Y.Snapshot) {
    typist.typed.clear()
    typist.deleted = []
    typist.erased = typist.erased.filter(set => !covers(snapshot, set))
    typist.undo.clear(true, false)
    typist.claimed = false
  }

  function narrow(typist: Typist, snapshot: Y.Snapshot) {
    unsavedEarlier(typist, snapshot)
    if (!typist.claimed) {
      typist.erased = typist.erased.filter(set => !covers(snapshot, set))
      return false
    }
    const inserts = [...typist.typed].every(([client, clock]) => (snapshot.sv.get(client) ?? 0) >= clock)
    const deletes = typist.deleted.every(set => covers(snapshot, set))
    if (inserts && deletes) {
      clear(typist, snapshot)
      return true
    }
    const typed = typist.typed.size
    typist.typed.forEach((clock, client) => (snapshot.sv.get(client) ?? 0) >= clock && typist.typed.delete(client))
    typist.undo.undoStack = typist.undo.undoStack.filter(item => !(insertsWithin(snapshot, item) && covers(snapshot, item.deletions)))
    return typist.typed.size < typed
  }

  function rebase(typist: Typist, base: Uint8Array) {
    let saved: Y.Snapshot
    try {
      saved = Y.decodeSnapshot(base)
    }
    catch {
      return
    }
    narrow(typist, saved) && claim(typist.conn, typist.room)
  }

  return {
    watch(conn: string, { room, doc, ids }: { room: string, doc: Y.Doc, ids: ReadonlySet<number> }, base?: Uint8Array) {
      if (!watched.has(doc)) {
        watched.add(doc)
        doc.on('afterTransaction', changed)
      }
      const undo = new Y.UndoManager(doc, { captureTimeout: 0, trackedOrigins: new Set([Object]), captureTransaction: transaction => connectionOf(transaction.origin)?.id === conn })
      undo.on('stack-item-added', ({ stackItem, origin }) => {
        const { clients, deletes } = connectionOf(origin)?.accepted ?? NOTHING
        stackItem.insertions = ofClients(stackItem.insertions, clients)
        stackItem.deletions = overlap(stackItem.deletions, deletes)
      })
      const typist: Typist = { conn, room, doc, typed: new Map(), deleted: [], erased: [], undo, claimed: false, seq: 0, ids, based: false, earlier: new Map() }
      typists.set(conn, typist)
      base && credit(typist, base)
    },
    based(room: string, base: Uint8Array) {
      typists.forEach(typist => typist.room === room && (typist.based ? rebase(typist, base) : credit(typist, base)))
    },
    claimed: (conn: string) => !!typists.get(conn)?.claimed,
    creditOf(conn: string) {
      const typist = typists.get(conn)
      return typist && { seq: ++typist.seq, credit: Y.encodeSnapshot(Y.createSnapshot(Y.mergeDeleteSets(typist.deleted), new Map(typist.typed))), erased: Y.encodeSnapshot(Y.createSnapshot(Y.mergeDeleteSets(typist.erased), new Map())) }
    },
    claims: () => [...typists.values()].filter(({ claimed }) => claimed).map(({ conn, room }) => ({ conn, room })),
    saved(room: string, encoded: Uint8Array) {
      const snapshot = Y.decodeSnapshot(encoded)
      const inRoom = [...typists.values()].filter(typist => typist.room === room)
      inRoom.forEach(typist => narrow(typist, snapshot))
      const still = inRoom.filter(({ claimed }) => claimed)
      return still.map(({ conn }) => conn)
    },
    refuse(conn: string) {
      const typist = typists.get(conn)
      if (!typist) {
        return { clientIds: [], undo: new Uint8Array(), seen: new Uint8Array(), change: new Uint8Array(), copies: [] }
      }
      const copy = forkOf(typist.doc)
      const seen = Y.encodeSnapshot(Y.snapshot(copy))
      const before = Y.encodeStateVector(copy)
      const undo = new Y.UndoManager(copy, { captureTimeout: 0 })
      const earlier = Y.createDeleteSet()
      typist.earlier.forEach((item, client) => rangesOf(earlier).set(client, [item]))
      const rejoined = typist.earlier.size ? [{ insertions: earlier, deletions: Y.createDeleteSet() }] : []
      undo.undoStack = [...rejoined, ...typist.undo.undoStack].map(({ insertions, deletions }) => ({ insertions, deletions, meta: new Map() })) as typeof undo.undoStack
      const putBack = Y.mergeDeleteSets(undo.undoStack.map(({ deletions }) => deletions))
      const was = Y.snapshot(copy)
      while (undo.undoStack.length) {
        undo.undo()
      }
      const after = Y.snapshot(copy)
      const update = Y.equalSnapshots(was, after) ? new Uint8Array() : Y.encodeStateAsUpdate(copy, before)
      const { clients, ds } = changeOf(was, after)
      const change = Y.encodeSnapshot(Y.createSnapshot(ds, new Map(clients.map(client => [client, after.sv.get(client)!]))))
      const copies = copiesIn(copy, putBack)
      undo.destroy()
      copy.destroy()
      const clientIds = [...typist.typed.keys()]
      typist.undo.destroy()
      typists.delete(conn)
      return { clientIds, undo: update, seen, change, copies }
    },
    leaving(conn: string) {
      const typist = typists.get(conn)
      if (!typist?.claimed) {
        return undefined
      }
      const from = Y.decodeStateVector(Y.encodeStateVector(typist.doc))
      typist.typed.forEach((_, client) => from.delete(client))
      return Y.encodeStateAsUpdate(typist.doc, Y.encodeStateVector(from))
    },
    moved(conn: string, room: string) {
      const typist = typists.get(conn)
      typist && (typist.room = room)
    },
    forget(conn: string) {
      typists.get(conn)?.undo.destroy()
      typists.delete(conn)
    },
  }
}

export type Typists = ReturnType<typeof createTypists>
