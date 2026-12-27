// Takes a window's update only if it applies whole in its own transaction: items only under editor IDs its user owns, none waiting for items the room lacks, for a later item of its own ID or in a ring across IDs, and deletes only of items the room holds or the update brings, with what it took kept on the connection for the typing it credits; and at its first message, takes back the IDs its join newly claimed that the room already holds, unless the row the room was loaded from names them as its user's.
import * as Y from 'yjs'
import type { Extension } from '@hocuspocus/server'
import type { Authors } from '../access/authors'
import { closeError, SESSION_CLOSES } from '../hooks/closes'
import { isPerson } from '../hooks/sessions'
import type { Person } from '../hooks/sessions'

const SYNC_STEP_2 = 1
const UPDATE = 2

function groupsIn(update: Uint8Array) {
  let count = 0
  for (let at = 0, shift = 1; at < update.length; at++, shift *= 128) {
    count += (update[at]! & 0x7F) * shift
    if (update[at]! < 0x80) {
      return count
    }
  }
  return -1
}

function inRing(waits: Map<number, Set<number>>) {
  const done = new Set<number>()
  const open = new Set<number>()
  const visit = (client: number): boolean => {
    if (done.has(client) || open.has(client)) {
      return open.has(client)
    }
    open.add(client)
    const found = [...waits.get(client) ?? []].some(visit)
    open.delete(client)
    done.add(client)
    return found
  }
  return [...waits.keys()].some(visit)
}

export interface Accepted { clients: number[], deletes: ReturnType<typeof Y.decodeUpdate>['ds'] }

export function acceptedIfWhole(doc: Y.Doc, update: Uint8Array): Accepted | undefined {
  let decoded: ReturnType<typeof Y.decodeUpdate>
  try {
    decoded = Y.decodeUpdate(update)
  }
  catch {
    return undefined
  }
  const { structs, ds } = decoded
  const reach = new Map<number, number>()
  const reachOf = (client: number) => reach.get(client) ?? Y.getState(doc.store, client)
  if (new Set(structs.map(struct => struct.id.client)).size !== groupsIn(update)) {
    return undefined
  }
  for (const struct of structs) {
    const { client, clock } = struct.id
    if (struct instanceof Y.Skip) {
      continue
    }
    const at = reachOf(client)
    if (clock > at) {
      return undefined
    }
    reach.set(client, Math.max(at, clock + struct.length))
  }
  const waits = new Map<number, Set<number>>()
  const found = (item: Y.Item, id: Y.ID | null) => {
    if (!id || id.clock < Y.getState(doc.store, id.client)) {
      return true
    }
    if (id.client === item.id.client || id.clock >= reachOf(id.client)) {
      return id.client === item.id.client && id.clock < item.id.clock
    }
    waits.set(item.id.client, (waits.get(item.id.client) ?? new Set()).add(id.client))
    return true
  }
  const missing = structs.some(struct => struct instanceof Y.Item && !(found(struct, struct.origin) && found(struct, struct.rightOrigin) && (!(struct.parent instanceof Y.ID) || found(struct, struct.parent))))
  const deletesAhead = [...ds.clients].some(([client, ranges]) => ranges.some(({ clock, len }) => clock + len > reachOf(client)))
  return missing || inRing(waits) || deletesAhead ? undefined : { clients: [...new Set(structs.map(struct => struct.id.client))], deletes: ds }
}

export function guardUpdates({ authorsOf, seeded = () => undefined }: { authorsOf: (person: Person) => Pick<Authors, 'owner' | 'forget'>, seeded?: (doc: Y.Doc) => Map<number, string> | undefined }): Extension {
  async function settle(person: Person, doc: Y.Doc) {
    const won = person.won ?? []
    person.won = undefined
    const named = seeded(doc)
    await Promise.all(won.filter(id => Y.getState(doc.store, id) > 0 && named?.get(id) !== person.user).map(id => authorsOf(person).forget(id, person.user))).catch(() => {
      throw closeError(SESSION_CLOSES.redis)
    })
  }

  return {
    async beforeSync({ type, payload, document, context }) {
      isPerson(context) && context.won && await settle(context, document)
      if (type !== SYNC_STEP_2 && type !== UPDATE) {
        return
      }
      const accepted = acceptedIfWhole(document, payload)
      if (!accepted || !isPerson(context)) {
        throw closeError(SESSION_CLOSES.unapplied)
      }
      const owners = await Promise.all(accepted.clients.map(client => authorsOf(context).owner(client))).catch(() => {
        throw closeError(SESSION_CLOSES.redis)
      })
      if (owners.some(owner => owner !== context.user)) {
        throw closeError(SESSION_CLOSES.unapplied)
      }
      context.accepted = accepted
    },
  }
}
