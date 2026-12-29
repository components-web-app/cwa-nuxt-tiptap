// The one way state goes into a text's live room: on its owner while its term holds, a load's row, a leaver's last typing, an op's edit, made in one transaction with any update it takes in, in the room or in a copy of it, and the API's cleaning of the room's own save with the edit it carries, as one change and only over the state that save sent; on a relay, an op's edit at its unlock.
import * as Y from 'yjs'
import type { DirectRoom } from '../owner/ports'
import type { Term } from '../owner/term'
import { forkOf } from './fork'
import { holdsAll } from './holds'

interface Room { doc: Y.Doc }

const UNLOCK_ORIGIN = { source: 'unlock' }

export const EMPTY_SV = Y.encodeStateVector(new Map())

export function unlockInto(doc: Y.Doc, edit: Uint8Array) {
  Y.applyUpdate(doc, edit, UNLOCK_ORIGIN)
}

export function createRoomEntry({ term, origin }: { term: Pick<Term, 'act' | 'check'>, origin: unknown }) {
  const put = (room: Room, update: Uint8Array) => term.act(() => Y.applyUpdate(room.doc, update, origin))

  function holds(room: Room, sent: Uint8Array, updates: Uint8Array[]) {
    if (!updates.length) {
      return holdsAll(room.doc, sent)
    }
    const copy = forkOf(Y.mergeUpdates([Y.encodeStateAsUpdate(room.doc), ...updates]))
    const held = holdsAll(copy, sent)
    copy.destroy()
    return held
  }

  return {
    load: (direct: Pick<DirectRoom, 'transact'>, y: Uint8Array) => term.act(() => direct.transact(doc => Y.applyUpdate(doc, y, origin))),
    peer: put,
    edit: put,
    landed: (room: Room, sent: Uint8Array, updates: Uint8Array[]) => term.act(() => {
      if (!holds(room, sent, updates)) {
        return false
      }
      updates.length && Y.applyUpdate(room.doc, Y.mergeUpdates(updates), origin)
      return true
    }) ?? false,
    editIn<T>(room: Room, make: (transaction: Y.Transaction) => T, update?: Uint8Array): T {
      term.check()
      let made: T | undefined
      room.doc.transact((transaction) => {
        update && Y.applyUpdate(room.doc, update)
        made = make(transaction)
      }, origin)
      return made as T
    },
  }
}

export type RoomEntry = ReturnType<typeof createRoomEntry>
