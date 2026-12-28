// One lock's answers on one relay: each window waited for until its doc holds the snapshot it answered with, deletes included, cut after 1.5 s without that, and the ack sent once, when none is left to wait for.
import * as Y from 'yjs'
import type { Clock } from '../owner/ports'
import { whenHolds } from './covers'

export const ANSWER_MS = 1_500

export interface Answering { id: string, doc?: Y.Doc }

interface Waiting { conn: Answering, timer: () => void, covering: () => void }

export function createAnswers({ clock, cut, acked }: { clock: Clock, cut: (conn: string) => void, acked: (conns: string[]) => void }) {
  const waiting = new Map<string, Waiting>()
  const answered = new Set<string>()
  let started = false
  let sent = false

  function settle() {
    if (started && !sent && !waiting.size) {
      sent = true
      acked([...answered])
    }
  }

  function done(id: string) {
    const wait = waiting.get(id)
    wait?.timer()
    wait?.covering()
    waiting.delete(id)
    return wait
  }

  return {
    add(conn: Answering) {
      if (waiting.has(conn.id) || answered.has(conn.id)) {
        return
      }
      waiting.set(conn.id, { conn, covering: () => {}, timer: clock.after(ANSWER_MS, () => {
        done(conn.id) && cut(conn.id)
        settle()
      }) })
    },
    locked(conn: string, seen: Uint8Array) {
      const wait = waiting.get(conn)
      if (!wait?.conn.doc) {
        return
      }
      let snapshot: Y.Snapshot
      try {
        snapshot = Y.decodeSnapshot(seen)
      }
      catch {
        return
      }
      wait.covering()
      wait.covering = whenHolds(wait.conn.doc, snapshot, () => {
        done(conn)
        answered.add(conn)
        settle()
      })
    },
    gone(conn: string) {
      done(conn) && settle()
    },
    start() {
      started = true
      settle()
    },
    stop() {
      ;[...waiting.keys()].forEach(done)
    },
  }
}
