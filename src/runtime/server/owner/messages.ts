// Handles what a text's owner hears from the relays: operations, claims of typing, presence, leavers, refusals, refresh hints, hellos asked, and a newer owner.
import * as Y from 'yjs'
import type { Holder } from '../saving/proxy'
import type { Op, OpBody, Pipeline, SaveOutcome, TextRoom } from './core'
import type { People } from './people'
import type { Reads } from './reads'

type Ask = Extract<Op, { type: 'ask' }>

export interface HeardDeps {
  room: () => TextRoom | undefined
  term: () => number
  ops: () => number
  origin: unknown
  people: People
  pipeline: Pipeline
  reads: Pick<Reads, 'fresh'>
  changed: () => void
  save: (holder: Holder) => Promise<SaveOutcome>
  send: (message: OpBody) => void
  standDown: () => void
}

export function createHeard(deps: HeardDeps) {
  const { people, pipeline } = deps
  let asks: Ask[] = []

  function stale(room: TextRoom, name: string) {
    name === room.name || deps.send({ type: 'lineage', room: name, gen: room.gen })
    return name !== room.name
  }

  function answer(ask: Ask, room: TextRoom) {
    stale(room, ask.room) || deps.send({ type: 'hello', id: ask.id, gen: room.gen, ops: deps.ops(), base: Y.encodeSnapshot(room.saved.snapshot), ...(pipeline.notice && { notice: pipeline.notice }) })
  }

  function heard(message: Op) {
    const room = deps.room()
    switch (message.type) {
      case 'start':
        return pipeline.start(message)
      case 'ack':
      case 'done':
        return pipeline.heard(message)
      case 'ask':
        return room ? answer(message, room) : asks.push(message)
      case 'typed':
        if (room && stale(room, message.room)) {
          return
        }
        people.typed(message)
        return deps.changed()
      case 'here':
        people.here(message.server, message.conns)
        room && new Set(Object.values(message.conns)).forEach(shown => stale(room, shown))
        return deps.changed()
      case 'left':
        if (!room || message.room !== room.name) {
          return
        }
        Y.applyUpdate(room.doc, message.update, deps.origin)
        people.left(message.conn)
        deps.save({ server: message.server, conn: message.conn }).finally(() => people.closed(message.conn))
        return
      case 'refused':
        people.closed(message.conn)
        return pipeline.refuse(message.conn, message.clientIds, message.undo)
      case 'refresh':
        return room && deps.reads.fresh(room.target.iri).then((fresh) => {
          const now = deps.room()
          !fresh.gone && now && fresh.html !== now.saved.html && pipeline.outside(fresh)
        }, () => {})
      case 'owner':
        message.term > deps.term() && deps.standDown()
    }
  }

  return {
    heard,
    loaded(room: TextRoom) {
      asks.forEach(ask => answer(ask, room))
      asks = []
    },
  }
}
