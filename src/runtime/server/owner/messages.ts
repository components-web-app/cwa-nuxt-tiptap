// Handles what a text's owner hears from the relays, held from before it takes the lease until its room loads and then in the order heard: operations, claims of typing and their credits, presence, leavers, their last typing put into the room through its room entry, refusals, refresh hints that find the text changed or gone, and hellos asked, answered with the ops finished and, of those, the Deletes and the records of ops past the ones the window saw; any message naming a higher term outranks it, unacted on.
import * as Y from 'yjs'
import { encodeMessage } from '../../co-editing/protocol'
import type { DeletedAt, OpRan } from '../../co-editing/protocol'
import { createInbox } from '../linking/inbox'
import type { Holder } from '../saving/proxy'
import type { RoomEntry } from '../text/room-entry'
import type { Claims } from './unsaved'
import type { Op, OpBody, Pipeline, SaveOutcome, TextRoom } from './core'
import type { People } from './people'
import { settledRead } from './reads'
import type { Reads } from './reads'

type Ask = Extract<Op, { type: 'ask' }>

const REPEAT_MS = 5000
const ONCE = new Set<Op['type']>(['ack', 'start', 'done', 'refresh', 'ask'])

export interface HeardDeps {
  now: () => number
  room: () => TextRoom | undefined
  term: () => number
  ops: () => number
  deletes: () => DeletedAt[]
  ran: () => OpRan[]
  entry: Pick<RoomEntry, 'peer'>
  people: People
  claims: Claims
  pipeline: Pipeline
  reads: Pick<Reads, 'fresh'>
  changed: () => void
  save: (holder: Holder) => Promise<SaveOutcome>
  send: (message: OpBody) => void
  outranked: (term: number) => void
}

export function createHeard(deps: HeardDeps) {
  const { people, claims, pipeline } = deps
  const inbox = createInbox<Op>()
  const recent = new Map<string, number>()

  function repeated(message: Op) {
    if (!ONCE.has(message.type)) {
      return false
    }
    const now = deps.now()
    recent.forEach((at, key) => now - at >= REPEAT_MS && recent.delete(key))
    const key = encodeMessage('op', message)
    return recent.has(key) || !recent.set(key, now)
  }

  function closed(conn: string) {
    people.closed(conn)
    claims.closed(conn)
  }

  function creditTakeOut(change: Uint8Array) {
    let taken: Y.Snapshot
    try {
      taken = Y.decodeSnapshot(change)
    }
    catch {
      return
    }
    claims.own({ clients: [...taken.sv.keys()], ds: taken.ds })
  }

  function stale(room: TextRoom, name: string) {
    name === room.name || deps.send({ type: 'lineage', room: name, gen: room.gen })
    return name !== room.name
  }

  function answer(ask: Ask, room: TextRoom) {
    const ops = deps.ops()
    const deletes = deps.deletes().filter(one => one.ops <= ops)
    const ran = deps.ran().filter(one => one.ops <= ops && one.ops > (ask.after ?? 0))
    stale(room, ask.room) || deps.send({ type: 'hello', id: ask.id, gen: room.gen, ops, base: Y.encodeSnapshot(room.saved.snapshot), holds: Y.encodeSnapshot(Y.snapshot(room.doc)), ...(pipeline.notice && { notice: pipeline.notice.text, noticeOp: pipeline.notice.opId }), ...(deletes.length > 0 && { deletes }), ...(ran.length > 0 && { ran }) })
  }

  function heard(message: Op) {
    const room = deps.room()
    if (message.term > deps.term()) {
      deps.outranked(message.term)
      return
    }
    if ((message.type === 'start' && message.op.kind === 'retired') || repeated(message)) {
      return
    }
    switch (message.type) {
      case 'start': {
        const { op } = message
        return op.kind === 'retired' || pipeline.start({ ...message, op })
      }
      case 'ack':
      case 'done':
        return pipeline.heard(message)
      case 'ask':
        return room && answer(message, room)
      case 'typed':
        if (room && stale(room, message.room)) {
          return
        }
        claims.typed(message) && people.typed(message)
        return deps.changed()
      case 'here':
        people.here(message.server, message.conns)
        room && new Set(Object.values(message.conns)).forEach(shown => stale(room, shown))
        return deps.changed()
      case 'left':
        if (!room || message.room !== room.name) {
          return
        }
        deps.entry.peer(room, message.update)
        claims.left(message.conn)
        deps.save({ server: message.server, conn: message.conn }).finally(() => closed(message.conn))
        return
      case 'refused':
        closed(message.conn)
        claims.disown(message.conn, message.clientIds)
        creditTakeOut(message.change)
        return room && message.room === room.name && pipeline.refuse(message.conn, message.clientIds, message.undo, message.seen, message.copies, message.why)
      case 'refresh':
        return room && settledRead(deps.room, deps.reads.fresh).then(async (fresh) => {
          const now = deps.room()
          if (!fresh || !now) {
            return
          }
          const live = fresh.gone && now.target.iri !== now.text.iri ? await deps.reads.fresh(now.text.iri) : fresh
          if (live.gone) {
            return pipeline.gone()
          }
          live.html !== now.saved.html && pipeline.outside(live)
        }).catch(() => {})
    }
  }

  return {
    heard: (message: Op) => inbox.put(message),
    loaded() {
      inbox.open((message) => {
        heard(message)
      })
    },
    close: () => inbox.close(),
  }
}
