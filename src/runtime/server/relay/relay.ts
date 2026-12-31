// One server's side of every shared text it holds windows on: each window's session and its messages, heard once its join is in, each text kept held while a join to it is in progress, each change a window makes sent to the owner as its credit, and a window that came back credited with its words already in the room past the last save heard of that room, every message for the owner handed straight to an owner on this server as well as sent through Redis, in the order sent, the cookies and users kept for the owner's writes, a refused typist's undo, and that of its person's connections still leaving the text on every server, that of a typist the API could not confirm, taken before its session is closed to join again, and of its person's connections still leaving the text here once their leave save shows anything but stored, or of someone the API refused as they came back, and of their window whose save was out once its answer shows anything but stored, a window refused or not confirmed while a write as it is out closed with its typing kept until that answer shows anything but stored, or until a save heard after it is stored, or the leaving grace after it, shows what is still unsaved, sent to each new owner until an op after it unlocks, each window's closing told to whoever joined it, the end of a leaving grace taken as no answer to a save as it that is still out, unless a save already holds its typing, each window's flush answered once a save holds its typing, every session closed, and every lock checked against Redis, when Redis is lost or may have dropped what was sent to this server, and a text's lease taken if it is free when this server's owner of that text stands down.
import type { KeyObject } from 'node:crypto'
import type * as Y from 'yjs'
import { encodeMessage } from '../../co-editing/protocol'
import type { Messages, RefuseWhy } from '../../co-editing/protocol'
import { personKey } from '../access/access'
import { createRelayWrites, isWrite, serveRelayWrites } from '../linking/relay-write'
import type { Answer, HeldConnection, OwnerRequest } from '../linking/relay-write'
import { createTypists } from '../saving/unsaved'
import type { ConnectionOf } from '../saving/unsaved'
import { namesOf } from '../owner/names'
import type { Text } from '../owner/names'
import type { Bus } from '../owner/bus'
import type { ApiFetch, Clock, Redis } from '../owner/ports'
import type { CloseWhy } from './ops'
import { holdText } from './held'
import type { Held } from './held'
import { hearWindow } from './windows'

export type { CloseWhy } from './ops'
export const LEAVING_MS = 10_000
const FLUSH_WAIT_MS = 8_000
const FLUSH_POLL_MS = 100

export type Joining = { id: string, text: Text, iri: string, room: string, cookie: string, user: string, canWrite: boolean, ended?: (why: CloseWhy) => void } & ({ doc: Y.Doc, ids: ReadonlySet<number> } | { doc?: undefined, ids?: undefined })

interface Connection extends HeldConnection { room: string, key: string, person: string, doc?: Y.Doc, ended?: (why: CloseWhy) => void }

type Op = Messages['op']

export interface RelayHooks {
  refused?: (conn: string) => void
  dropped?: (conn: string, message: string) => void
}

export interface WindowPorts {
  tell: (conn: string, message: Messages['toWindow']) => void
  close: (conn: string, why: CloseWhy) => void
  flush: (room: string) => Promise<void>
  allowed: (conn: string) => Promise<boolean>
  doc?: (room: string) => Y.Doc | undefined
}

const NO_WINDOWS: WindowPorts = { tell: () => {}, close: () => {}, flush: async () => {}, allowed: async () => true }

export async function createRelay({ site, server, bus, redis, clock, apiUrl, fetch, contributorsKey, connectionOf, own, toOwner = () => {}, windows = NO_WINDOWS, hooks = {} }: { site: string, server: string, bus: Bus, redis: Redis, clock: Clock, apiUrl: string, fetch: ApiFetch, contributorsKey?: KeyObject, connectionOf: ConnectionOf, own: (text: Text) => void, toOwner?: (text: Text, message: Op) => void, windows?: WindowPorts, hooks?: RelayHooks }) {
  const texts = new Map<string, Held>()
  const entering = new Map<string, Promise<Held>>()
  const conns = new Map<string, Connection>()
  const joining = new Set<string>()
  const joins = new Map<string, number>()
  const closing = new Set<string>()
  const writing = new Map<string, number>()
  const aside = new WeakSet<Connection>()
  const learned = new Map<string, number>()

  const heldOf = (conn: string) => texts.get(conns.get(conn)?.key ?? '')
  const publish = (text: Text, message: Op) => {
    toOwner(text, message)
    return bus.publish(namesOf(text).op, encodeMessage('op', message))
  }
  const send = (held: Held, message: Op) => publish(held.text, message)

  function close(id: string, why: CloseWhy) {
    if (!closing.has(id)) {
      closing.add(id)
      windows.close(id, why)
      conns.get(id)?.ended?.(why)
    }
  }

  function endLineage(id: string, gen: number) {
    if (!closing.has(id)) {
      windows.tell(id, { type: 'lineage', gen })
      close(id, 'lineage')
    }
  }

  function claim(conn: string, room: string) {
    const held = heldOf(conn)
    const user = conns.get(conn)?.user
    const credit = held && user && typists.creditOf(conn)
    credit && send(held, { type: 'typed', term: held.highest, server, conn, room, user, ...credit })
  }

  const typists = createTypists({ connectionOf, claim })
  const writes = createRelayWrites({
    apiUrl,
    fetch,
    contributorsKey,
    now: clock.now,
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

  function wrote(id: string) {
    const left = (writing.get(id) ?? 1) - 1
    left ? writing.set(id, left) : writing.delete(id)
  }

  async function run(id: string, request: OwnerRequest, term: number): Promise<Answer> {
    const write = isWrite(request.kind)
    write && writing.set(id, (writing.get(id) ?? 0) + 1)
    const answer = await writes.run(id, request, term).finally(() => write && wrote(id))
    const conn = conns.get(id)
    const held = heldOf(id)
    const stored = !!conn && aside.has(conn) && answer.status >= 200 && answer.status < 300
    const unsure = conn && !stored && held?.refusals.answered(conn, answer.status)
    if (conn && [401, 403].includes(answer.status) && typists.claimed(id)) {
      conn.open && close(id, 'refused')
      relay.refuse(id)
      return answer
    }
    unsure && turnAway(held!, [conn!], unsure)
    if (stored) {
      writing.has(id) || clock.after(LEAVING_MS, () => conns.get(id) === conn && endGrace(held!, conn))
      return answer
    }
    conn && !conn.open && !conn.leaving && drop(id)
    return answer
  }

  await serveRelayWrites({ bus, site, server, run })

  async function enter(text: Text) {
    const id = namesOf(text).id
    const newest = learned.get(id)
    learned.delete(id)
    const held: Held = await holdText(text, {
      server,
      clock,
      redis,
      bus,
      tell: windows.tell,
      flush: windows.flush,
      docOf: windows.doc,
      conn: conn => conns.get(conn),
      newest,
      publish,
      close,
      endLineage,
      claims: held => typists.claims().filter(({ conn }) => held.has(conn)).forEach(({ conn, room }) => claim(conn, room)),
      saved(ids, room, snapshot) {
        const told = typists.saved(room, snapshot).filter(conn => ids.has(conn))
        settleAside(held, ids)
        told.forEach(conn => claim(conn, room))
      },
      based: (room, base) => typists.based(room, base),
      own: () => texts.get(id) === held && own(text),
      lost: () => relay.lost(),
      unlocked: () => held.conns.size || leaveText(held),
      barred: person => barIn(held, person),
    })
    texts.set(id, held)
    return held
  }

  function hold(text: Text) {
    const key = namesOf(text).id
    const known = texts.get(key) ?? entering.get(key)
    if (known) {
      return Promise.resolve(known)
    }
    const made = enter(text).finally(() => entering.delete(key))
    entering.set(key, made)
    return made
  }

  function drop(id: string) {
    const conn = conns.get(id)
    if (!conn) {
      return
    }
    conns.delete(id)
    closing.delete(id)
    typists.forget(id)
    const held = texts.get(conn.key)
    held?.conns.delete(id)
    held?.hellos.gone(id)
    held && letGo(held)
  }

  const bar = (text: Text, person: string) => publish(text, { type: 'barred', term: 0, person })

  function barIn(held: Held, person: string, refused: Connection[] = [], why: RefuseWhy = 'refused') {
    const closed = [...held.conns].flatMap(other => conns.get(other) ?? []).filter(other => !other.open && other.person === person && !refused.includes(other))
    const leaving = why === 'refused' ? closed.filter(other => other.leaving) : []
    const saving = refused.filter(one => writing.has(one.id))
    turnAway(held, [...refused.filter(one => !saving.includes(one)), ...leaving], why)
    saving.forEach(one => setAside(held, one, why))
    closed.filter(other => !leaving.includes(other)).forEach(other => held.refusals.whileSaving(other, why))
  }

  function setAside(held: Held, one: Connection, why: RefuseWhy) {
    held.ops.leaving(one)
    one.open = false
    aside.add(one)
    held.refusals.whileSaving(one, why)
    held.presence.renew()
  }

  function settleAside(held: Held, ids: Set<string>) {
    const settled = [...ids].flatMap(id => conns.get(id) ?? []).filter(conn => aside.has(conn) && !writing.has(conn.id))
    settled.forEach(conn => endGrace(held, conn))
  }

  function turnAway(held: Held, refused: Connection[], why: RefuseWhy) {
    for (const one of refused) {
      const { clientIds, undo, seen, change, copies } = typists.refuse(one.id)
      held.ops.leaving(one)
      one.open = false
      held.refusals.add({ type: 'refused', server, conn: one.id, room: one.room, clientIds, undo, seen, change, copies, why }, held.ops.lockIds())
    }
    refused.length && held.presence.renew()
    refused.forEach(one => drop(one.id))
  }

  function endGrace(held: Held, conn: Connection) {
    const unsure = held.refusals.answered(conn, 0)
    unsure && typists.claimed(conn.id) ? turnAway(held, [conn], unsure) : drop(conn.id)
  }

  function letGo(held: Held) {
    !held.conns.size && !held.ops.holdsLock() && leaveText(held)
  }

  function leaveText(held: Held) {
    if (texts.get(held.names.id) !== held || joins.has(held.names.id)) {
      return
    }
    texts.delete(held.names.id)
    held.stop()
  }

  const relay = {
    run,
    async join({ id, text, iri, room, doc, ids, cookie, user, canWrite, ended }: Joining): Promise<{ joined: boolean, lineage?: number }> {
      const key = namesOf(text).id
      joining.add(id)
      joins.set(key, (joins.get(key) ?? 0) + 1)
      try {
        const held = await hold(text)
        doc && await held.recheckLock()
        if (!joining.delete(id)) {
          return { joined: false }
        }
        const newer = doc ? held.lineage.newerThan(room) ?? held.lineage.awayFrom(room) : undefined
        if (newer !== undefined) {
          endLineage(id, newer)
          return { joined: false, lineage: newer }
        }
        const conn: Connection = { id, text: key, published: text.iri, iri, field: text.field, cookie, user, canWrite, open: true, leaving: false, room, key, person: personKey(site, cookie), doc, ended }
        conns.set(id, conn)
        held.conns.add(id)
        doc && typists.watch(id, { room, doc, ids: ids! }, held.bases.get(room))
        held.ops.joined(conn)
        await held.presence.renew()
        return { joined: true }
      }
      finally {
        const left = joins.get(key)! - 1
        left ? joins.set(key, left) : joins.delete(key)
        const held = texts.get(key)
        held && letGo(held)
      }
    },
    heard(id: string, message: Messages['fromWindow']) {
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn?.open || !held || closing.has(id)) {
        hooks.dropped?.(id, message.type)
        return
      }
      hearWindow({ conn, ops: held.ops, hellos: held.hellos, tell: windows.tell, allowed: windows.allowed, dropped: () => hooks.dropped?.(id, message.type), refresh: () => send(held, { type: 'refresh', term: held.highest, server, iri: conn.iri }) }, message)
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
      const answer = await writes.run(id, { kind: 'read', iri: conn.iri, background: true }, held.highest)
      return answer.status === 200 ? answer.body : undefined
    },
    heardLocal(text: Text, message: Op) {
      texts.get(namesOf(text).id)?.heard(message)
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
      held.presence.renew()
      if (!update) {
        drop(id)
        return
      }
      conn.leaving = true
      send(held, { type: 'left', term: held.highest, server, conn: id, room: conn.room, update })
      clock.after(LEAVING_MS, () => conns.get(id) === conn && endGrace(held, conn))
    },
    refuse(id: string, unheld?: { text: Text, person: string }) {
      joining.delete(id)
      const conn = conns.get(id)
      const held = heldOf(id)
      if (!conn || !held) {
        unheld && relay.barred(unheld.text, unheld.person)
        return
      }
      barIn(held, conn.person, [conn])
      bar(held.text, conn.person)
      hooks.refused?.(id)
    },
    unconfirmed(id: string) {
      joining.delete(id)
      const conn = conns.get(id)
      const held = heldOf(id)
      conn && held && barIn(held, conn.person, [conn], 'unconfirmed')
      windows.close(id, 'closed')
    },
    barred(text: Text, person: string) {
      const held = texts.get(namesOf(text).id)
      held && barIn(held, person)
      bar(text, person)
    },
    moved(text: Text, room: string, gen: number) {
      texts.get(namesOf(text).id)?.lineage.moved(room, gen)
    },
    learn(text: Text, gen: number) {
      const id = namesOf(text).id
      const held = texts.get(id)
      held ? held.lineage.learn(gen) : learned.set(id, Math.max(gen, learned.get(id) ?? -1))
    },
    lost() {
      ;[...conns.values()].filter(conn => conn.open && conn.doc).forEach(conn => close(conn.id, 'redis'))
    },
    ownerGone(text: Text) {
      void texts.get(namesOf(text).id)?.presence.takeIfFree()
    },
    holders: (text: Text) => [...texts.get(namesOf(text).id)?.conns ?? []].filter(id => conns.get(id)?.open).map(conn => ({ server, conn, shows: conns.get(conn)!.doc && conns.get(conn)!.room })),
    claimed: (id: string) => typists.claimed(id),
    holds: (id: string) => conns.has(id),
  }
  bus.onGap(() => {
    relay.lost()
    texts.forEach(held => held.recheckLock(true))
  })
  return relay
}

export type Relay = Awaited<ReturnType<typeof createRelay>>
