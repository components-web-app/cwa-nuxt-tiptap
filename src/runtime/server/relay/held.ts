// One text as one relay holds it: its windows, the highest owner term it has heard, below which it takes only unlocks, passed to its windows though it no longer holds their lock, as the end of a lock it still holds only, and, whatever its term, a person turned away, its op channel heard one message at a time in the order it came, so no message passes an unlock still flushing, and the lock of an operation already running, read when it began to listen, again as each window joins and again after Redis may have dropped messages, when every lock it holds that Redis no longer does ends as expired, the newest save it heard of each room, from a save or a hello, and its part in the text's locks, hellos, saves, lineage, presence and refusals.
import type * as Y from 'yjs'
import { decodeMessage } from '../../co-editing/protocol'
import type { Messages } from '../../co-editing/protocol'
import { namesOf } from '../owner/names'
import type { Text } from '../owner/names'
import type { Bus } from '../owner/bus'
import type { Clock, Redis } from '../owner/ports'
import { createInbox } from '../linking/inbox'
import { createRelayOps } from './ops'
import type { CloseWhy, OpConnection } from './ops'
import { createHellos } from './hello'
import { createLineage, genOf } from './lineage'
import { createPresence } from './presence'
import { createRefusals } from './refusals'

type Op = Messages['op']
type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never

export interface HeldDeps {
  server: string
  clock: Clock
  redis: Redis
  bus: Bus
  tell: (conn: string, message: Messages['toWindow']) => void
  flush: (room: string) => Promise<void>
  docOf?: (room: string) => Y.Doc | undefined
  conn: (id: string) => OpConnection | undefined
  newest?: number
  publish: (text: Text, message: Op) => void
  close: (conn: string, why: CloseWhy) => void
  endLineage: (conn: string, gen: number) => void
  claims: (conns: Set<string>) => void
  saved: (conns: Set<string>, room: string, snapshot: Uint8Array) => void
  based: (room: string, base: Uint8Array) => void
  own: () => void
  lost: () => void
  unlocked: () => void
  barred: (person: string) => void
}

export async function holdText(text: Text, deps: HeldDeps) {
  const names = namesOf(text)
  const conns = new Set<string>()
  const bases = new Map<string, Uint8Array>()
  const based = (room: string, base: Uint8Array) => {
    bases.set(room, base)
    deps.based(room, base)
  }
  const of = () => [...conns].flatMap(id => deps.conn(id) ? [deps.conn(id)!] : [])
  const windows = () => of().filter(conn => conn.open && conn.doc)
  const send = (message: OpBody) => deps.publish(text, { ...message, term: held.highest } as Op)

  const lineage = createLineage({ newest: deps.newest, windows, end: deps.endLineage })
  const docOf = (room: string) => deps.docOf?.(room) ?? windows().find(conn => conn.room === room)?.doc
  const ops = createRelayOps({ server: deps.server, clock: deps.clock, conns: of, docOf, send, tell: deps.tell, close: deps.close, flush: deps.flush, unlocked: deps.unlocked })
  const hellos = createHellos({ server: deps.server, send, tell: deps.tell, conn: deps.conn, learn: gen => lineage.learn(gen), end: deps.endLineage, docOf, flush: deps.flush, based })
  const refusals = createRefusals(send)
  const presence = createPresence({
    server: deps.server,
    clock: deps.clock,
    redis: deps.redis,
    names,
    open: () => Object.fromEntries(of().filter(conn => conn.open).map(conn => [conn.id, conn.room])),
    send,
    reclaim: () => deps.claims(conns),
    own: deps.own,
    lost: deps.lost,
  })

  const inbox = createInbox<Op>()
  inbox.open(hear)
  const heard = (message: Op) => inbox.put(message)

  function hear(message: Op) {
    if (message.type === 'barred') {
      return deps.barred(message.person)
    }
    const counts = message.term >= held.highest || (message.type === 'unlock' && ops.lockIds().includes(message.opId))
    if (!counts && message.type !== 'unlock') {
      return undefined
    }
    const passed = ops.heard(message, counts)
    switch (message.type) {
      case 'owner':
        held.highest = message.term
        deps.claims(conns)
        refusals.resend()
        hellos.resend()
        ops.restart()
        break
      case 'saved':
        held.highest = message.term
        windows().filter(conn => conn.room === message.room).forEach(conn => deps.tell(conn.id, { type: 'saved', base: message.snapshot }))
        deps.saved(conns, message.room, message.snapshot)
        based(message.room, message.snapshot)
        break
      case 'unlock':
        counts && refusals.unlocked(message.opId)
        break
      case 'hello':
        hellos.heard(message)
        break
      case 'lineage':
        genOf(message.room) > message.gen ? lineage.moved(message.room, message.gen) : lineage.learn(message.gen)
    }
    return passed
  }

  async function recheckLock(gap = false) {
    const before = ops.lockIds()
    const read = await deps.redis.get(names.lock).then(value => value ?? '', () => undefined)
    const running = decodeMessage('op', read ?? '')
    const lock = running?.type === 'lock' ? running : undefined
    lock && heard(lock)
    gap && read !== undefined && ops.missed(before.filter(opId => opId !== lock?.opId))
  }

  let stopListening = () => {}
  const held = {
    text,
    names,
    conns,
    bases,
    highest: 0,
    ops,
    hellos,
    lineage,
    presence,
    refusals,
    heard,
    recheckLock,
    send,
    stop() {
      ops.stop()
      presence.stop()
      stopListening()
    },
  }
  stopListening = await deps.bus.listen(names.op, (raw) => {
    const message = decodeMessage('op', raw)
    message && heard(message)
  })
  await recheckLock()
  return held
}

export type Held = Awaited<ReturnType<typeof holdText>>
