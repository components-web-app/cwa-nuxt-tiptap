// One relay's part in a text's operations: a lock older than the newest heard, by term and then until, ignored, each lock passed to its windows in the room unless its unlock was already heard, a lock for another op, or Redis no longer holding it, ending any whose unlock it missed as expired, a window joining during it locked too, the ack sent once every answer is covered or cut, the unlock's edit applied to its doc before the unlock is passed on, one from an outranked owner whose lock it no longer holds passed on without ending or barring any lock of that op, an expired lock ending its windows' joins, go and fail passed to the starter, a starter leaving before go told to the owner as having left rather than given up, and a start whose unlock was heard never sent again.
import * as Y from 'yjs'
import type { Messages, Operation } from '../../co-editing/protocol'
import type { Clock } from '../owner/ports'
import { EMPTY_SV, unlockInto } from '../text/room-entry'
import { createAnswers } from './answers'

export { ANSWER_MS } from './answers'
export const RELAY_LOCK_MS = 20_000

type Op = Messages['op']
type OpOf<T extends Op['type']> = Extract<Op, { type: T }>
type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never

export type CloseWhy = 'refused' | 'closed' | 'cut' | 'gone' | 'expired' | 'lineage' | 'redis'

export interface OpConnection { id: string, room: string, open: boolean, person: string, user: string, doc?: Y.Doc, ids?: ReadonlySet<number> }

interface Lock { opId: string, room: string, until: number, answers: ReturnType<typeof createAnswers>, expire: () => void }

export interface RelayOpsDeps {
  server: string
  clock: Clock
  conns: () => OpConnection[]
  docOf: (room: string) => Y.Doc | undefined
  send: (message: OpBody) => void
  tell: (conn: string, message: Messages['toWindow']) => void
  close: (conn: string, why: CloseWhy) => void
  flush: (room: string) => Promise<void>
  unlocked?: () => void
}

export function createRelayOps({ server, clock, conns, docOf, send, tell, close, flush, unlocked = () => {} }: RelayOpsDeps) {
  const locks = new Map<string, Lock>()
  const seen = new Set<string>()
  const starts = new Map<string, { conn: string, person: string, user: string, op: Operation, went: boolean }>()

  const once = (key: string) => !seen.has(key) && !!seen.add(key)
  const windowsOn = (room: string) => conns().filter(conn => conn.open && conn.doc && conn.room === room)

  function end(opId: string) {
    const lock = locks.get(opId)
    lock?.expire()
    lock?.answers.stop()
    locks.delete(opId)
    lock && !locks.size && unlocked()
    return lock
  }

  function expired(opId: string) {
    const lock = end(opId)
    lock && windowsOn(lock.room).forEach(conn => close(conn.id, 'expired'))
  }

  function lockOne(lock: Lock, conn: OpConnection) {
    tell(conn.id, { type: 'lock', opId: lock.opId, until: lock.until })
    lock.answers.add(conn)
  }

  let newest = { term: -Infinity, until: -Infinity }
  function lock(message: OpOf<'lock'>) {
    if (message.term < newest.term || (message.term === newest.term && message.until < newest.until)) {
      return
    }
    newest = { term: message.term, until: message.until }
    if (seen.has(`unlock ${message.opId}`) || !once(`lock ${message.opId} ${message.until}`)) {
      return
    }
    const missed = [...locks.keys()].filter(opId => opId !== message.opId)
    const known = locks.get(message.opId)
    known?.expire()
    const held: Lock = known ?? {
      opId: message.opId,
      room: message.room,
      until: message.until,
      expire: () => {},
      answers: createAnswers({
        clock,
        cut: conn => close(conn, 'cut'),
        acked: (answered) => {
          const doc = docOf(message.room)
          send({ type: 'ack', opId: message.opId, server, conns: answered, sv: doc ? Y.encodeStateVector(doc) : EMPTY_SV, seen: Y.encodeSnapshot(doc ? Y.snapshot(doc) : Y.emptySnapshot) })
        },
      }),
    }
    held.until = message.until
    held.expire = clock.after(RELAY_LOCK_MS, () => expired(message.opId))
    locks.set(message.opId, held)
    missed.forEach(expired)
    windowsOn(message.room).forEach(conn => lockOne(held, conn))
    held.answers.start()
  }

  async function unlock(message: OpOf<'unlock'>, counts: boolean) {
    if (counts && !once(`unlock ${message.opId}`)) {
      return
    }
    const doc = docOf(message.room)
    doc && unlockInto(doc, message.edit)
    await flush(message.room).catch(() => {})
    const { opId, ops, changed, sv, edit, base, takeOut, prior, notice, deleted } = message
    conns().filter(conn => conn.open && (!conn.doc || conn.room === message.room)).forEach(conn => tell(conn.id, { type: 'unlock', opId, ops, changed, sv, edit, base, takeOut, prior, ...(notice && { notice }), ...(deleted && { deleted }) }))
    if (counts) {
      end(opId)
      starts.delete(opId)
    }
  }

  return {
    heard(message: Op, counts = true): Promise<void> | undefined {
      switch (message.type) {
        case 'lock':
          lock(message)
          return
        case 'unlock':
          return unlock(message, counts)
        case 'cut':
          conns().filter(conn => conn.open && message.conns.includes(conn.id)).forEach(conn => close(conn.id, 'cut'))
          return
        case 'gone':
          conns().filter(conn => conn.open).forEach(conn => close(conn.id, 'gone'))
          return
        case 'go': {
          const started = starts.get(message.opId)
          if (started && !started.went) {
            started.went = true
            tell(started.conn, { type: 'go', opId: message.opId })
          }
          return
        }
        case 'fail': {
          const started = starts.get(message.opId)
          started && once(`fail ${message.opId}`) && tell(started.conn, { type: 'fail', opId: message.opId, reason: message.reason })
          starts.delete(message.opId)
        }
      }
    },
    joined(conn: OpConnection) {
      conn.doc && locks.forEach(held => held.room === conn.room && lockOne(held, conn))
    },
    locked(conn: OpConnection, opId: string, seen: Uint8Array) {
      locks.get(opId)?.answers.locked(conn.id, seen)
    },
    leaving(conn: OpConnection) {
      locks.forEach(held => held.answers.gone(conn.id))
      ;[...starts].filter(([, started]) => started.conn === conn.id).forEach(([opId, started]) => {
        started.went || send({ type: 'done', server, opId, ok: false, person: started.person, left: true })
        starts.delete(opId)
      })
    },
    start(conn: OpConnection, opId: string, op: Operation) {
      starts.set(opId, { conn: conn.id, person: conn.person, user: conn.user, op, went: false })
      send({ type: 'start', server, conn: conn.id, person: conn.person, user: conn.user, opId, op })
    },
    restart() {
      starts.forEach((started, opId) => started.went || send({ type: 'start', server, conn: started.conn, person: started.person, user: started.user, opId, op: started.op }))
    },
    done(conn: OpConnection, opId: string, ok: boolean) {
      send({ type: 'done', server, opId, ok, person: conn.person })
      starts.delete(opId)
    },
    missed: (opIds: string[]) => opIds.forEach(expired),
    lockIds: () => [...locks.keys()],
    holdsLock: () => locks.size > 0,
    stop() {
      locks.forEach((held) => {
        held.expire()
        held.answers.stop()
      })
      locks.clear()
    },
  }
}

export type RelayOps = ReturnType<typeof createRelayOps>
