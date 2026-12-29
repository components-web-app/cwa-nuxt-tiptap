// Keeps, for each connection a relay holds, what it changed since a save covered it: every client id it typed with, what its own transactions took out of this server's copy, what else its updates erased, and its undo stack, each only of what the update check accepted from it, given as its credit with a count that rises at every send each time it changes anything, from which a refusal builds the update that takes its unsaved changes back out of a copy, with that copy's snapshot, the change the take-out makes, and which item each one it puts back copies.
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

  function clear(typist: Typist, snapshot: Y.Snapshot) {
    typist.typed.clear()
    typist.deleted = []
    typist.erased = typist.erased.filter(set => !covers(snapshot, set))
    typist.undo.clear(true, false)
    typist.claimed = false
  }

  return {
    watch(conn: string, room: string, doc: Y.Doc) {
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
      typists.set(conn, { conn, room, doc, typed: new Map(), deleted: [], erased: [], undo, claimed: false, seq: 0 })
    },
    claimed: (conn: string) => !!typists.get(conn)?.claimed,
    creditOf(conn: string) {
      const typist = typists.get(conn)
      return typist && { seq: ++typist.seq, credit: Y.encodeSnapshot(Y.createSnapshot(Y.mergeDeleteSets(typist.deleted), new Map(typist.typed))), erased: Y.encodeSnapshot(Y.createSnapshot(Y.mergeDeleteSets(typist.erased), new Map())) }
    },
    claims: () => [...typists.values()].filter(({ claimed }) => claimed).map(({ conn, room }) => ({ conn, room })),
    saved(room: string, encoded: Uint8Array) {
      const snapshot = Y.decodeSnapshot(encoded)
      const still: string[] = []
      typists.forEach((typist) => {
        if (typist.room !== room) {
          return
        }
        if (!typist.claimed) {
          typist.erased = typist.erased.filter(set => !covers(snapshot, set))
          return
        }
        const all = [...typist.typed].every(([client, clock]) => (snapshot.sv.get(client) ?? 0) >= clock) && typist.deleted.every(set => covers(snapshot, set))
        if (all) {
          clear(typist, snapshot)
          return
        }
        typist.undo.undoStack = typist.undo.undoStack.filter(item => !(insertsWithin(snapshot, item) && covers(snapshot, item.deletions)))
        still.push(typist.conn)
      })
      return still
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
      undo.undoStack = typist.undo.undoStack.map(({ insertions, deletions }) => ({ insertions, deletions, meta: new Map() })) as typeof undo.undoStack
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
