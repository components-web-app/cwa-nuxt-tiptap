// One server's side of every shared text it holds connections to: its presence with each room's epoch, the typing claims it sends the owner, the cookies it keeps for the owner's writes, a refused typist's undo, sent to each new owner until its op moves the room, its windows' part in each operation, their refresh hints passed to the owner, each window's flush answered once a save holds its typing, and the lease taken whenever it is free.
import type * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Messages } from '../../co-editing/protocol'
import { parseRoom } from '../../co-editing/room-name'
import { personKey } from '../access/access'
import { readRow } from '../text/state-row'
import { createRelayOps } from '../operations/relay-ops'
import { loadRoom } from '../operations/load-room'
import type { OpConnection, RelayOps } from '../operations/relay-ops'
import { createRelayWrites, serveRelayWrites } from '../linking/relay-write'
import type { Answer, HeldConnection, OwnerRequest } from '../linking/relay-write'
import { createTypists } from '../saving/typists'
import { namesOf } from './names'
import type { Text } from './names'
import { RENEW_MS } from './lease'
import type { Bus } from './bus'
import type { ApiFetch, Clock, Redis } from './ports'

export const PRESENCE_MS = 10_000
export const LEAVING_MS = 10_000
export const FLUSH_WAIT_MS = 8_000
const FLUSH_POLL_MS = 100

export interface Joining { id: string, text: Text, iri: string, room: string, doc?: Y.Doc, cookie: string, canWrite: boolean }

interface Connection extends HeldConnection { room: string, key: string, person: string, doc?: Y.Doc }

interface Held {
  text: Text
  names: ReturnType<typeof namesOf>
  conns: Set<string>
  highest: number
  ops: RelayOps
  stop: () => void
  renewal?: () => void
  refusals: Map<string, Extract<Op, { type: 'refused' }>>
}

export interface RelayHooks {
  moved?: (conns: string[], epoch: number) => void
  refused?: (conn: string) => void
}

export interface WindowPorts {
  tell: (conn: string, message: Messages['toWindow']) => void
  close: (conn: string, refused?: boolean) => void
  flush: (room: string) => Promise<void>
  allowed: (conn: string) => Promise<boolean>
}

type Op = Messages['op']
const LOCAL: Op['type'][] = ['ack', 'reply', 'start', 'done', 'refresh']

export async function createRelay({ site, server, bus, redis, clock, apiUrl, fetch, connectionOf, own, toOwner = () => {}, windows = { tell: () => {}, close: () => {}, flush: async () => {}, allowed: async () => true }, hooks = {} }: { site: string, server: string, bus: Bus, redis: Redis, clock: Clock, apiUrl: string, fetch: ApiFetch, connectionOf: (origin: unknown) => string | undefined, own: (text: Text) => void, toOwner?: (text: Text, message: Op) => void, windows?: WindowPorts, hooks?: RelayHooks }) {
  const texts = new Map<string, Held>()
  const conns = new Map<string, Connection>()
  const joining = new Set<string>()

  const heldOf = (conn: string) => texts.get(conns.get(conn)?.key ?? '')
  const send = (held: Held, message: Op) => {
    LOCAL.includes(message.type) && toOwner(held.text, message)
    return bus.publish(held.names.op, encodeMessage('op', message))
  }

  function claim(conn: string, room: string) {
    const held = heldOf(conn)
    held && send(held, { type: 'typed', term: held.highest, server, conn, room })
  }

  const typists = createTypists({ connectionOf, claim })
  const writes = createRelayWrites({
    apiUrl,
    fetch,
    connection: id => conns.get(id),
    highestTerm(key, term) {
      const held = texts.get(key)
      if (!held || term < held.highest) {
        return false
      }
      held.highest = term
      return true
    },
  })

  async function run(id: string, request: OwnerRequest, term: number): Promise<Answer> {
    const answer = await writes.run(id, request, term)
    const conn = conns.get(id)
    if (conn && [401, 403].includes(answer.status) && typists.claimed(id)) {
      conn.open && windows.close(id, true)
      relay.refuse(id)
      return answer
    }
    conn && !conn.open && !conn.leaving && drop(id)
    return answer
  }

  await serveRelayWrites({ bus, site, server, run })

  function roomsOf(held: Held) {
    return Object.fromEntries([...held.conns].flatMap(id => conns.get(id)?.open ? [[id, conns.get(id)!.room]] : []))
  }

  async function renew(held: Held) {
    held.renewal?.()
    held.renewal = undefined
    const open = roomsOf(held)
    if (!Object.keys(open).length) {
      send(held, { type: 'here', term: held.highest, server, conns: {} })
      return
    }
    held.renewal = clock.after(RENEW_MS, () => renew(held))
    await redis.set(held.names.here(server), JSON.stringify(open), 'PX', PRESENCE_MS).catch(() => null)
    send(held, { type: 'here', term: held.highest, server, conns: open })
    typists.claims().filter(({ conn }) => held.conns.has(conn)).forEach(({ conn, room }) => claim(conn, room))
    const owner = await redis.get(held.names.lease).catch(() => undefined)
    owner === null && texts.get(held.names.id) === held && Object.keys(roomsOf(held)).length && own(held.text)
  }

  const opConn = (conn: Connection): OpConnection => conn

  function heard(held: Held, raw: string) {
    const message = decodeMessage('op', raw)
    message && heardOp(held, message)
  }

  function heardOp(held: Held, message: Op) {
    if (message.term < held.highest) {
      return
    }
    held.ops.heard(message)
    switch (message.type) {
      case 'owner':
        held.highest = message.term
        typists.claims().filter(({ conn }) => held.conns.has(conn)).forEach(({ conn, room }) => claim(conn, room))
        held.refusals.forEach(refused => send(held, { ...refused, term: held.highest }))
        held.ops.restart()
        return
      case 'unlock':
        held.refusals.forEach((refused, conn) => (message.epochs[refused.room] ?? 0) > (parseRoom(refused.room)?.epoch ?? 0) && held.refusals.delete(conn))
        return
      case 'ended':
        held.refusals.forEach((refused, conn) => refused.room === message.room && held.refusals.delete(conn))
        return
      case 'saved':
        held.highest = message.term
        typists.saved(message.room, message.snapshot).filter(conn => held.conns.has(conn)).forEach(conn => claim(conn, message.room))
        return
      case 'moved':
        message.server === server && hooks.moved?.([...held.conns].filter(id => conns.get(id)?.room === message.room), message.epoch)
    }
  }

  async function rowOf(held: Held, iri: string, wanted?: string) {
    const by = [wanted, ...held.conns].find(id => id && conns.get(id)?.open)
    if (!by) {
      return undefined
    }
    const answer = await writes.run(by, { kind: 'rows', iri, background: true }, held.highest)
    const member = ((answer.body ?? {}) as { member?: unknown[] }).member
    return answer.status === 200 ? readRow(member?.[0]) : undefined
  }

  async function enter(text: Text) {
    const names = namesOf(text)
    const held: Held = { text, names, conns: new Set(), highest: 0, stop: () => {}, ops: undefined as unknown as RelayOps, refusals: new Map() }
    held.ops = createRelayOps({
      server,
      live: text.iri,
      clock,
      conns: () => [...held.conns].flatMap(id => conns.has(id) ? [opConn(conns.get(id)!)] : []),
      send: message => send(held, { ...message, term: held.highest } as Op),
      tell: windows.tell,
      flush: windows.flush,
      epochOfRow: async (iri, conn) => (await rowOf(held, iri, conn))?.epoch,
      unlocked: () => held.conns.size || leaveText(held),
    })
    texts.set(names.id, held)
    held.stop = await bus.listen(names.op, raw => heard(held, raw))
    return held
  }

  function drop(id: string) {
    const conn = conns.get(id)
    if (!conn) {
      return
    }
    conns.delete(id)
    typists.forget(id)
    const held = texts.get(conn.key)
    held?.conns.delete(id)
    held && !held.conns.size && !held.ops.holdsLock() && leaveText(held)
  }

  function leaveText(held: Held) {
    if (texts.get(held.names.id) !== held) {
      return
    }
    held.ops.stop()
    held.stop()
    held.renewal?.()
    texts.delete(held.names.id)
  }

  const relay = {
    run,
    async join({ id, text, iri, room, doc, cookie, canWrite }: Joining): Promise<{ moved?: number, name?: string, ended?: string }> {
      const key = namesOf(text).id
      joining.add(id)
      const held = texts.get(key) ?? await enter(text)
      const newer = doc ? await held.ops.hold(room, id) : undefined
      const current = newer || !joining.has(id) ? undefined : texts.get(key) ?? await enter(text)
      if (!joining.delete(id)) {
        return {}
      }
      if (newer && 'ended' in newer) {
        windows.tell(id, { type: 'ended', name: newer.ended })
        return { ended: newer.ended }
      }
      if (newer) {
        windows.tell(id, { type: 'moved', epoch: newer.epoch, ...(newer.name && { name: newer.name }) })
        return { moved: newer.epoch, ...(newer.name && { name: newer.name }) }
      }
      if (!current) {
        return {}
      }
      conns.set(id, { id, text: key, published: text.iri, iri, field: text.field, cookie, canWrite, open: true, leaving: false, room, key, person: personKey(site, cookie), doc })
      current.conns.add(id)
      doc && typists.watch(id, room, doc)
      await renew(current)
      return {}
    },
    heard(id: string, message: Messages['fromWindow']) {
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn?.open || !held) {
        return
      }
      switch (message.type) {
        case 'locked':
          return held.ops.locked(conn, message.opId)
        case 'start':
          if (!conn.canWrite || ('room' in message.op && parseRoom(message.op.room)?.iri !== conn.iri)) {
            windows.tell(id, { type: 'fail', opId: message.opId, reason: 'refused' })
            return
          }
          windows.allowed(id).then((allowed) => {
            if (!conn.open) {
              return
            }
            if (!allowed) {
              windows.tell(id, { type: 'fail', opId: message.opId, reason: 'refused' })
              return
            }
            held.ops.start(conn, message.opId, message.op)
          }, () => {})
          return
        case 'done':
          return held.ops.done(conn, message.opId, message.ok)
        case 'resync':
          return held.ops.resync(conn, message.room)
        case 'refresh':
          send(held, { type: 'refresh', term: held.highest, iri: conn.iri })
      }
    },
    async load(id: string, room: string) {
      const held = heldOf(id)
      if (!held) {
        throw new Error(`${id} holds no text`)
      }
      return loadRoom(room, iri => rowOf(held, iri, id))
    },
    async flush(id: string) {
      const until = clock.now() + FLUSH_WAIT_MS
      while (conns.get(id)?.open && typists.claimed(id) && clock.now() < until) {
        await new Promise<void>(resolve => clock.after(FLUSH_POLL_MS, resolve))
      }
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn?.open || !held || typists.claimed(id)) {
        return undefined
      }
      const answer = await writes.run(id, { kind: 'read', iri: conn.iri, ...(conn.iri === conn.published && { published: true }), background: true }, held.highest)
      return answer.status === 200 ? answer.body : undefined
    },
    heardLocal(text: Text, message: Op) {
      const held = texts.get(namesOf(text).id)
      held && heardOp(held, message)
    },
    leave(id: string) {
      joining.delete(id)
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn || !held || !conn.open) {
        return
      }
      held.ops.leaving(conn)
      conn.open = false
      const update = typists.leaving(id)
      renew(held)
      if (!update) {
        drop(id)
        return
      }
      conn.leaving = true
      send(held, { type: 'left', term: held.highest, server, conn: id, room: conn.room, update })
      clock.after(LEAVING_MS, () => conns.get(id) === conn && drop(id))
    },
    refuse(id: string) {
      joining.delete(id)
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn || !held) {
        return
      }
      const { clientIds, undo } = typists.refuse(id)
      held.ops.leaving(conn)
      conn.open = false
      const refused = { type: 'refused' as const, term: held.highest, conn: id, room: conn.room, clientIds, undo }
      undo.length && held.refusals.set(id, refused)
      send(held, refused)
      drop(id)
      renew(held)
      hooks.refused?.(id)
    },
    holders: (text: Text) => [...texts.get(namesOf(text).id)?.conns ?? []].filter(id => conns.get(id)?.open).map(conn => ({ server, conn, shows: conns.get(conn)!.doc && conns.get(conn)!.room })),
    claimed: (id: string) => typists.claimed(id),
    holds: (id: string) => conns.has(id),
  }
  return relay
}

export type Relay = Awaited<ReturnType<typeof createRelay>>
