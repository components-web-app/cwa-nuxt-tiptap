// Holds the owner's answer to a window's hello until the room on this server holds the owner's room as the answer's snapshot names it, deletes included, then flushes the room's document to its windows before the answer goes; a newer answer for the window takes the place of one still waiting, and a window gone drops it.
import * as Y from 'yjs'
import { whenHolds } from './covers'

export function createHelloGate({ docOf, flush }: { docOf: (room: string) => Y.Doc | undefined, flush: (room: string) => Promise<void> }) {
  const waiting = new Map<string, () => void>()

  function drop(conn: string) {
    waiting.get(conn)?.()
    waiting.delete(conn)
  }

  return {
    pass(conn: string, room: string, holds: Uint8Array, deliver: () => void) {
      drop(conn)
      const doc = docOf(room)
      let stop = () => {}
      const wait = () => stop()
      waiting.set(conn, wait)
      const go = () => {
        void flush(room).catch(() => {}).then(() => {
          if (waiting.get(conn) === wait) {
            waiting.delete(conn)
            deliver()
          }
        })
      }
      if (doc) {
        stop = whenHolds(doc, Y.decodeSnapshot(holds), go)
      }
      else {
        go()
      }
    },
    drop,
  }
}
