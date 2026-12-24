// Keeps, for each connection a relay holds, what it changed since a save covered it: every client id it typed with, what it deleted, and its undo stack, from which a refusal builds the update that takes its unsaved changes back out of a copy.
import * as Y from 'yjs'

type DeleteSet = Y.Snapshot['ds']

interface Typist {
  conn: string
  room: string
  doc: Y.Doc
  typed: Map<number, number>
  deleted: DeleteSet[]
  undo: Y.UndoManager
  claimed: boolean
}

type DeleteItem = { clock: number, len: number }
const rangesOf = (set: DeleteSet) => (set as unknown as { clients: Map<number, DeleteItem[]> }).clients

function holds(set: DeleteSet, client: number, { clock, len }: DeleteItem) {
  return (rangesOf(set).get(client) ?? []).some(item => item.clock <= clock && item.clock + item.len >= clock + len)
}

function covers(snapshot: Y.Snapshot, set: DeleteSet) {
  return [...rangesOf(set)].every(([client, items]) => items.every(item => holds(snapshot.ds, client, item)))
}

function insertsWithin(snapshot: Y.Snapshot, item: { insertions: DeleteSet }) {
  return [...rangesOf(item.insertions)].every(([client, items]) => items.every(({ clock, len }) => (snapshot.sv.get(client) ?? 0) >= clock + len))
}

export function createTypists({ connectionOf, claim }: { connectionOf: (origin: unknown) => string | undefined, claim: (conn: string, room: string) => void }) {
  const typists = new Map<string, Typist>()
  const watched = new WeakSet<Y.Doc>()

  function changed(transaction: Y.Transaction) {
    const conn = connectionOf(transaction.origin)
    const typist = conn === undefined ? undefined : typists.get(conn)
    if (!typist || typist.doc !== transaction.doc) {
      return
    }
    let any = false
    transaction.afterState.forEach((clock, client) => {
      if (clock > (transaction.beforeState.get(client) ?? 0)) {
        typist.typed.set(client, Math.max(clock, typist.typed.get(client) ?? 0))
        any = true
      }
    })
    if (rangesOf(transaction.deleteSet).size) {
      typist.deleted.push(transaction.deleteSet)
      any = true
    }
    if (any && !typist.claimed) {
      typist.claimed = true
      claim(conn!, typist.room)
    }
  }

  function clear(typist: Typist) {
    typist.typed.clear()
    typist.deleted = []
    typist.undo.clear(true, false)
    typist.claimed = false
  }

  return {
    watch(conn: string, room: string, doc: Y.Doc) {
      if (!watched.has(doc)) {
        watched.add(doc)
        doc.on('afterTransaction', changed)
      }
      const undo = new Y.UndoManager(doc, { captureTimeout: 0, trackedOrigins: new Set([Object]), captureTransaction: transaction => connectionOf(transaction.origin) === conn })
      typists.set(conn, { conn, room, doc, typed: new Map(), deleted: [], undo, claimed: false })
    },
    claimed: (conn: string) => !!typists.get(conn)?.claimed,
    claims: () => [...typists.values()].filter(({ claimed }) => claimed).map(({ conn, room }) => ({ conn, room })),
    saved(room: string, encoded: Uint8Array) {
      const snapshot = Y.decodeSnapshot(encoded)
      const still: string[] = []
      typists.forEach((typist) => {
        if (typist.room !== room || !typist.claimed) {
          return
        }
        const all = [...typist.typed].every(([client, clock]) => (snapshot.sv.get(client) ?? 0) >= clock) && typist.deleted.every(set => covers(snapshot, set))
        if (all) {
          clear(typist)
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
        return { clientIds: [], undo: new Uint8Array() }
      }
      const copy = new Y.Doc({ gc: false })
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(typist.doc))
      const before = Y.encodeStateVector(copy)
      const undo = new Y.UndoManager(copy, { captureTimeout: 0 })
      undo.undoStack = typist.undo.undoStack.map(({ insertions, deletions }) => ({ insertions, deletions, meta: new Map() })) as typeof undo.undoStack
      const was = Y.snapshot(copy)
      while (undo.undoStack.length) {
        undo.undo()
      }
      const update = Y.equalSnapshots(was, Y.snapshot(copy)) ? new Uint8Array() : Y.encodeStateAsUpdate(copy, before)
      undo.destroy()
      copy.destroy()
      const clientIds = [...typist.typed.keys()]
      typist.undo.destroy()
      typists.delete(conn)
      return { clientIds, undo: update }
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
