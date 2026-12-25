// One relay's answers to a text's operations: each lock passed once to its own windows on the locked rooms and acked, or to all but the windows it leaves free, unacked, a reply for each window as its `locked` arrives, joins held until the unlock or 20 s without a renewal and told the lock and its unlock, the unlock passed on after a flush with each window's base, and go, fail, moved and ended passed to their windows.
import * as Y from 'yjs'
import type { Messages, Operation } from '../../co-editing/protocol'
import { parseRoom } from '../../co-editing/room-name'
import type { Clock } from '../owning/ports'

export const RELAY_LOCK_MS = 20_000

type Op = Messages['op']
type ToWindow = Messages['toWindow']
type OpOf<T extends Op['type']> = Extract<Op, { type: T }>
type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never

export interface OpConnection { id: string, room: string, open: boolean, person: string, doc?: Y.Doc }

interface Lock { opId: string, rooms: Map<string, Uint8Array>, until: number, acked: Set<string>, replied: Set<string>, free?: Set<string>, expire: () => void }

export interface RelayOpsDeps {
  server: string
  live: string
  clock: Clock
  conns: () => OpConnection[]
  send: (message: OpBody) => void
  tell: (conn: string, message: ToWindow) => void
  flush: (room: string) => Promise<void>
  epochOfRow: (iri: string, conn?: string) => Promise<number | undefined>
  unlocked?: () => void
}

const iriOf = (room: string) => parseRoom(room)?.iri ?? ''
const epochOfRoom = (room: string) => parseRoom(room)?.epoch ?? 0

export function createRelayOps({ server, live, clock, conns, send, tell, flush, epochOfRow, unlocked = () => {} }: RelayOpsDeps) {
  const locks = new Map<string, Lock>()
  const seen = new Set<string>()
  const epochs = new Map<string, number>()
  const gone = new Map<string, string>()
  const joins: { room: string, conn?: string, resolve: () => void }[] = []
  const starts = new Map<string, { conn: string, person: string, op: Operation, went: boolean }>()

  const once = (key: string) => !seen.has(key) && !!seen.add(key)
  const openOn = (room: string) => conns().filter(conn => conn.open && conn.room === room)
  const windowsOn = (room: string) => openOn(room).filter(conn => conn.doc)
  const locking = (room: string) => [...locks.values()].some(lock => lock.rooms.has(room))

  function learn(iri: string, epoch: number) {
    epoch > (epochs.get(iri) ?? -1) && epochs.set(iri, epoch)
  }

  function letJoinsGo() {
    joins.filter(({ room }) => !locking(room)).forEach((join) => {
      joins.splice(joins.indexOf(join), 1)
      join.resolve()
    })
  }

  function end(opId: string) {
    const lock = locks.get(opId)
    if (!lock) {
      return
    }
    lock.expire()
    locks.delete(opId)
    letJoinsGo()
    locks.size || unlocked()
  }

  function reply(lock: Lock, conn: OpConnection) {
    const sv = lock.rooms.get(conn.room)
    if (!sv || !lock.acked.has(conn.id) || lock.replied.has(conn.id)) {
      return
    }
    lock.replied.add(conn.id)
    const update = conn.doc ? Y.encodeStateAsUpdate(conn.doc, sv) : Y.encodeStateAsUpdate(new Y.Doc())
    send({ type: 'reply', opId: lock.opId, conn: conn.id, room: conn.room, update })
  }

  async function expired(opId: string) {
    const lock = locks.get(opId)
    if (!lock) {
      return
    }
    locks.delete(opId)
    letJoinsGo()
    await Promise.all([...lock.rooms.keys()].map(room => resync(room)))
    locks.size || unlocked()
  }

  async function resync(room: string, conn?: string) {
    const epoch = await epochOfRow(iriOf(room), conn)
    if (epoch === undefined || epoch <= epochOfRoom(room)) {
      return
    }
    learn(iriOf(room), epoch)
    openOn(room).filter(one => !conn || one.id === conn).forEach(one => tell(one.id, { type: 'moved', epoch }))
  }

  function newerThanHeld(rooms: string[]) {
    rooms.forEach((room) => {
      const parsed = parseRoom(room)
      if (!parsed) {
        return
      }
      learn(parsed.iri, parsed.epoch)
      ;[...locks.values()].filter(lock => [...lock.rooms.keys()].some(held => iriOf(held) === parsed.iri && epochOfRoom(held) < parsed.epoch)).forEach(lock => end(lock.opId))
      conns().filter(conn => conn.open && iriOf(conn.room) === parsed.iri && epochOfRoom(conn.room) < parsed.epoch).forEach(conn => tell(conn.id, { type: 'moved', epoch: parsed.epoch }))
    })
  }

  function lock(message: OpOf<'lock'>) {
    if (!once(`lock ${message.opId} ${message.until}`)) {
      return
    }
    const rooms = Object.keys(message.rooms)
    newerThanHeld(rooms)
    const known = locks.get(message.opId)
    known?.expire()
    const held: Lock = known ?? { opId: message.opId, rooms: new Map(Object.entries(message.rooms)), until: message.until, acked: new Set(), replied: new Set(), free: message.free && new Set(message.free), expire: () => {} }
    held.until = message.until
    held.expire = clock.after(RELAY_LOCK_MS, () => expired(message.opId))
    locks.set(message.opId, held)
    if (held.free) {
      rooms.flatMap(windowsOn).filter(conn => !held.free!.has(conn.id)).forEach(conn => tell(conn.id, { type: 'lock', opId: message.opId, until: message.until }))
      return
    }
    const on = rooms.flatMap(windowsOn)
    if (!known) {
      on.forEach(conn => held.acked.add(conn.id))
      send({ type: 'ack', opId: message.opId, server, conns: on.map(({ id }) => id) })
    }
    on.forEach(conn => tell(conn.id, { type: 'lock', opId: message.opId, until: message.until }))
  }

  async function unlock(message: OpOf<'unlock'>) {
    if (!once(`unlock ${message.opId}`)) {
      return
    }
    const rooms = Object.keys(message.epochs)
    const free = locks.get(message.opId)?.free
    await Promise.all(rooms.map(room => flush(room).catch(() => {})))
    Object.entries(message.advanced ?? {}).forEach(([iri, epoch]) => learn(iri, epoch))
    rooms.forEach((room) => {
      const epoch = message.epochs[room]!
      learn(message.name ?? iriOf(room), epoch)
      message.name && message.name !== iriOf(room) && iriOf(room) !== live && gone.set(iriOf(room), message.name)
      const told = (person?: string): ToWindow => ({
        type: 'unlock',
        opId: message.opId,
        epoch,
        base: message.bases[room] ?? Y.encodeSnapshot(Y.emptySnapshot),
        ...(message.priors?.[room] && { prior: message.priors[room] }),
        ...(message.name && { name: message.name }),
        ...(message.notice && person !== message.actor && { notice: message.notice }),
      })
      openOn(room).filter(conn => !free?.has(conn.id)).forEach(conn => tell(conn.id, told(conn.person)))
      joins.filter(join => join.room === room && join.conn).forEach(join => tell(join.conn!, told()))
    })
    free || conns().filter(conn => conn.open && !conn.doc && !rooms.includes(conn.room)).forEach(conn => tell(conn.id, { type: 'unlock', opId: message.opId, epoch: 0, base: Y.encodeSnapshot(Y.emptySnapshot) }))
    end(message.opId)
  }

  return {
    heard(message: Op) {
      switch (message.type) {
        case 'lock':
          return lock(message)
        case 'unlock':
          return unlock(message)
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
          if (started && once(`fail ${message.opId}`)) {
            tell(started.conn, { type: 'fail', opId: message.opId, reason: message.reason })
            message.movedTo && message.epoch !== undefined && tell(started.conn, { type: 'moved', epoch: message.epoch, name: message.movedTo })
          }
          starts.delete(message.opId)
          return
        }
        case 'ended':
          if (once(`ended ${message.room}`)) {
            gone.set(iriOf(message.room), message.name)
            ;[...locks.values()].filter(held => held.rooms.has(message.room)).forEach(held => end(held.opId))
            openOn(message.room).forEach(conn => tell(conn.id, { type: 'ended', name: message.name }))
          }
          return
        case 'moved':
          if (message.server === server) {
            learn(message.name ?? iriOf(message.room), message.epoch)
            openOn(message.room).forEach(conn => tell(conn.id, { type: 'moved', epoch: message.epoch, ...(message.name && { name: message.name }) }))
          }
      }
    },
    locked(conn: OpConnection, opId: string) {
      const held = locks.get(opId)
      held && reply(held, conn)
    },
    leaving(conn: OpConnection) {
      locks.forEach(held => reply(held, conn))
      ;[...starts].filter(([, started]) => started.conn === conn.id).forEach(([opId, started]) => {
        started.went || send({ type: 'done', opId, ok: false, person: started.person })
        starts.delete(opId)
      })
    },
    start(conn: OpConnection, opId: string, op: Operation) {
      starts.set(opId, { conn: conn.id, person: conn.person, op, went: false })
      send({ type: 'start', server, conn: conn.id, person: conn.person, opId, op })
    },
    restart() {
      starts.forEach((started, opId) => started.went || send({ type: 'start', server, conn: started.conn, person: started.person, opId, op: started.op }))
    },
    done(conn: OpConnection, opId: string, ok: boolean) {
      send({ type: 'done', opId, ok, person: conn.person })
      starts.delete(opId)
    },
    resync: (conn: OpConnection, room: string) => resync(room, conn.id),
    async hold(room: string, conn?: string): Promise<{ epoch: number, name?: string } | { ended: string } | undefined> {
      if (locking(room)) {
        conn && [...locks.values()].filter(held => held.rooms.has(room)).forEach(held => tell(conn, { type: 'lock', opId: held.opId, until: held.until }))
        await new Promise<void>(resolve => joins.push({ room, conn, resolve }))
      }
      const ended = gone.get(iriOf(room))
      if (ended) {
        const to = epochs.get(ended)
        return to === undefined ? { ended } : { epoch: to, name: ended }
      }
      const newer = epochs.get(iriOf(room))
      return newer !== undefined && newer > epochOfRoom(room) ? { epoch: newer } : undefined
    },
    locking,
    holdsLock: () => locks.size > 0,
    stop() {
      locks.forEach(held => held.expire())
      locks.clear()
      joins.splice(0).forEach(join => join.resolve())
    },
  }
}

export type RelayOps = ReturnType<typeof createRelayOps>
