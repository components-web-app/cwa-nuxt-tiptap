// Hears one window's message on its relay: its lock answer, its hello, an action it starts, if it may, or finishes, and its hint that the page's stored text changed.
import type { Messages } from '../../co-editing/protocol'
import { parseRoom } from '../../co-editing/room-name'
import type { OpConnection, RelayOps } from './ops'
import type { createHellos } from './hello'

export interface Window extends OpConnection { iri: string, canWrite: boolean }

export function hearWindow({ conn, ops, hellos, tell, allowed, refresh }: {
  conn: Window
  ops: RelayOps
  hellos: ReturnType<typeof createHellos>
  tell: (conn: string, message: Messages['toWindow']) => void
  allowed: (conn: string) => Promise<boolean>
  refresh: () => void
}, message: Messages['fromWindow']) {
  switch (message.type) {
    case 'locked':
      return ops.locked(conn, message.opId, message.sv)
    case 'hello':
      return hellos.ask(conn)
    case 'start':
      if (!conn.canWrite || ('room' in message.op && parseRoom(message.op.room)?.iri !== conn.iri)) {
        tell(conn.id, { type: 'fail', opId: message.opId, reason: 'refused' })
        return
      }
      allowed(conn.id).then((yes) => {
        if (conn.open) {
          yes ? ops.start(conn, message.opId, message.op) : tell(conn.id, { type: 'fail', opId: message.opId, reason: 'refused' })
        }
      }, () => {})
      return
    case 'done':
      return ops.done(conn, message.opId, message.ok)
    case 'refresh':
      refresh()
  }
}
