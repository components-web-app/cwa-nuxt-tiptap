// One server's side of every shared text it holds connections to: its presence with each room's epoch, the typing claims it sends the owner, the cookies it keeps for the owner's writes, a refused typist's typing taken back out, and the lease taken whenever it is free.
import type * as Y from 'yjs'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Messages } from '../../co-editing/protocol'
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

export interface Joining { id: string, text: Text, iri: string, room: string, doc?: Y.Doc, cookie: string, canWrite: boolean }

interface Connection extends HeldConnection { room: string, key: string }

interface Held {
  text: Text
  names: ReturnType<typeof namesOf>
  conns: Set<string>
  highest: number
  stop: () => void
  renewal?: () => void
}

export interface RelayHooks {
  moved?: (conns: string[], epoch: number) => void
  refused?: (conn: string) => void
}

export async function createRelay({ site, server, bus, redis, clock, apiUrl, fetch, connectionOf, origin, own, hooks = {} }: { site: string, server: string, bus: Bus, redis: Redis, clock: Clock, apiUrl: string, fetch: ApiFetch, connectionOf: (origin: unknown) => string | undefined, origin: unknown, own: (text: Text) => void, hooks?: RelayHooks }) {
  const texts = new Map<string, Held>()
  const conns = new Map<string, Connection>()

  const heldOf = (conn: string) => texts.get(conns.get(conn)?.key ?? '')
  const send = (held: Held, message: Messages['op']) => bus.publish(held.names.op, encodeMessage('op', message))

  function claim(conn: string, room: string) {
    const held = heldOf(conn)
    held && send(held, { type: 'typed', term: held.highest, server, conn, room })
  }

  const typists = createTypists({ connectionOf, origin, claim })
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

  function heard(held: Held, raw: string) {
    const message = decodeMessage('op', raw)
    if (!message || !('term' in message) || message.term < held.highest) {
      return
    }
    switch (message.type) {
      case 'owner':
        held.highest = message.term
        typists.claims().filter(({ conn }) => held.conns.has(conn)).forEach(({ conn, room }) => claim(conn, room))
        return
      case 'saved':
        held.highest = message.term
        typists.saved(message.room, message.snapshot).filter(conn => held.conns.has(conn)).forEach(conn => claim(conn, message.room))
        return
      case 'moved':
        message.server === server && hooks.moved?.([...held.conns].filter(id => conns.get(id)?.room === message.room), message.epoch)
    }
  }

  async function enter(text: Text) {
    const names = namesOf(text)
    const held: Held = { text, names, conns: new Set(), highest: 0, stop: () => {} }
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
    if (held && !held.conns.size) {
      held.stop()
      held.renewal?.()
      texts.delete(conn.key)
    }
  }

  return {
    run,
    async join({ id, text, iri, room, doc, cookie, canWrite }: Joining) {
      const key = namesOf(text).id
      const held = texts.get(key) ?? await enter(text)
      conns.set(id, { id, text: key, published: text.iri, iri, field: text.field, cookie, canWrite, open: true, leaving: false, room, key })
      held.conns.add(id)
      doc && typists.watch(id, room, doc)
      await renew(held)
    },
    leave(id: string) {
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn || !held || !conn.open) {
        return
      }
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
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn || !held) {
        return
      }
      const clientIds = typists.refuse(id)
      conn.open = false
      send(held, { type: 'refused', term: held.highest, conn: id, room: conn.room, clientIds })
      drop(id)
      renew(held)
      hooks.refused?.(id)
    },
    holders: (text: Text) => [...texts.get(namesOf(text).id)?.conns ?? []].filter(id => conns.get(id)?.open).map(conn => ({ server, conn })),
    claimed: (id: string) => typists.claimed(id),
    holds: (id: string) => conns.has(id),
  }
}

export type Relay = Awaited<ReturnType<typeof createRelay>>
