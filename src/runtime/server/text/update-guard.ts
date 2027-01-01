// Closes a join whose first message shows its doc lacks words the room already holds under its fresh editor ID, and takes a window's update, in the room or in a Keep mine, only if it applies whole in its own transaction: items only under the editor IDs its join's grants name as its own, none waiting for items the room lacks, for a later item of its own ID or in a ring across IDs, and deletes only of items the room holds or the update brings, with what it took kept on the connection for the typing it credits, and whether it came as the sync of a join, whose deletes name all the window knew of, not only its own.
import * as Y from 'yjs'
import type { Extension } from '@hocuspocus/server'
import { closeError, SESSION_CLOSES } from '../hooks/closes'
import { isPerson } from '../hooks/sessions'

const SYNC_STEP_1 = 0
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

export interface Accepted { clients: number[], deletes: ReturnType<typeof Y.decodeUpdate>['ds'], synced: boolean }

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
  return missing || inRing(waits) || deletesAhead ? undefined : { clients: [...new Set(structs.map(struct => struct.id.client))], deletes: ds, synced: false }
}

export function ownUpdate(doc: Y.Doc, update: Uint8Array, ids: ReadonlySet<number>): Accepted | undefined {
  const accepted = acceptedIfWhole(doc, update)
  return accepted?.clients.every(client => ids.has(client)) ? accepted : undefined
}

function knownUnder(type: number, payload: Uint8Array, client: number) {
  try {
    return type === SYNC_STEP_1 ? Y.decodeStateVector(payload).get(client) ?? 0 : 0
  }
  catch {
    return 0
  }
}

export function guardUpdates(): Extension {
  const heard = new WeakSet<object>()
  return {
    async beforeSync({ type, payload, document, context }) {
      if (isPerson(context) && !heard.has(context)) {
        heard.add(context)
        if (context.fresh !== undefined && Y.getState(document.store, context.fresh) > knownUnder(type, payload, context.fresh)) {
          throw closeError(SESSION_CLOSES.unapplied)
        }
      }
      if (type !== SYNC_STEP_2 && type !== UPDATE) {
        return
      }
      const accepted = isPerson(context) ? ownUpdate(document, payload, context.ids) : undefined
      if (!accepted || !isPerson(context)) {
        throw closeError(SESSION_CLOSES.unapplied)
      }
      context.accepted = { ...accepted, synced: type === SYNC_STEP_2 }
    },
  }
}
