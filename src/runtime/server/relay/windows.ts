// Hears one window's message on its relay: its lock answer at once, its hello, an action it starts, if it may and any update of its own it sends with it is its own, each after its connection's previous start's access check, telling of one dropped as its check failed or its connection closed meanwhile, or finishes, after that action's own check, and its hint that the page's stored text changed.
import type { Messages, Operation } from '../../co-editing/protocol'
import { parseRoom } from '../../co-editing/room-name'
import type { OpConnection, RelayOps } from './ops'
import type { createHellos } from './hello'
import { ownUpdate } from '../text/update-guard'

export interface Window extends OpConnection { iri: string, canWrite: boolean }

const notOwn = (conn: Window, op: Operation) => op.kind === 'keep' && !!op.own && !(conn.doc && conn.ids && ownUpdate(conn.doc, op.own, conn.ids))

const checks = new WeakMap<Window, { last: Promise<void>, of: Map<string, Promise<void>> }>()

function checksOf(conn: Window) {
  const known = checks.get(conn) ?? { last: Promise.resolve(), of: new Map<string, Promise<void>>() }
  checks.set(conn, known)
  return known
}

export function hearWindow({ conn, ops, hellos, tell, allowed, dropped, refresh }: {
  conn: Window
  ops: RelayOps
  hellos: ReturnType<typeof createHellos>
  tell: (conn: string, message: Messages['toWindow']) => void
  allowed: (conn: string) => Promise<boolean>
  dropped: () => void
  refresh: () => void
}, message: Messages['fromWindow']) {
  switch (message.type) {
    case 'locked':
      return ops.locked(conn, message.opId, message.seen)
    case 'hello':
      return hellos.ask(conn)
    case 'start': {
      if (!conn.canWrite || ('room' in message.op && parseRoom(message.op.room)?.iri !== conn.iri) || notOwn(conn, message.op)) {
        tell(conn.id, { type: 'fail', opId: message.opId, reason: 'refused' })
        return
      }
      const turn = checksOf(conn)
      turn.last = turn.last.then(() => allowed(conn.id)).then((yes) => {
        if (!conn.open) {
          return dropped()
        }
        yes ? ops.start(conn, message.opId, message.op) : tell(conn.id, { type: 'fail', opId: message.opId, reason: 'refused' })
      }).catch(dropped)
      turn.of.set(message.opId, turn.last)
      return
    }
    case 'done': {
      const turn = checksOf(conn)
      const checked = turn.of.get(message.opId)
      turn.of.delete(message.opId)
      if (!checked) {
        return ops.done(conn, message.opId, message.ok)
      }
      checked.then(() => ops.done(conn, message.opId, message.ok))
      return
    }
    case 'refresh':
      refresh()
  }
}
