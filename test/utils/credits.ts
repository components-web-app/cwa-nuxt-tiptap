// Builds the typing claim a relay sends a text's owner for one connection, with the credit of what it inserted and took out and what else it erased.
import * as Y from 'yjs'
import type { Messages } from '../../src/runtime/co-editing/protocol'

type Typed = Extract<Messages['op'], { type: 'typed' }>

export function typedBy(server: string, conn: string, { user = `/_api/_/users/${conn}`, seq = 1, sv = new Map([[100, 1]]), ds = Y.createDeleteSet(), erased = Y.createDeleteSet(), room = 'room', term = 0 } = {}): Typed {
  return { type: 'typed', term, server, conn, room, user, seq, credit: Y.encodeSnapshot(Y.createSnapshot(ds, sv)), erased: Y.encodeSnapshot(Y.createSnapshot(erased, new Map())) }
}
