// Closes a join whose first message shows its doc lacks words the room already holds under its fresh editor ID, and takes a window's update only if it applies whole in its own transaction: items only under the editor IDs its join's grants name as its own, none waiting for items the room lacks, for a later item of its own ID or in a ring across IDs, and deletes only of items the room holds or the update brings, a sync's sending back of what the room itself waits to place, item for item as the room holds it, taken as no item of its own, with what it took kept on the connection for the typing it credits, and whether it came as the sync of a join, whose deletes name all the window knew of, not only its own.
import * as Y from 'yjs'
import { holds } from '../../co-editing/delete-sets'
import type { DeleteSet } from '../../co-editing/delete-sets'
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

interface Waiting { units: Map<string, string>, deletes: DeleteSet }

type Struct = ReturnType<typeof Y.decodeUpdate>['structs'][number]

const idOf = (id: Y.ID | null) => id ? `${id.client}:${id.clock}` : ''

function contentAt(content: Y.Item['content'], at: number) {
  if (content instanceof Y.ContentDeleted) {
    return 'deleted'
  }
  if (content instanceof Y.ContentString || content instanceof Y.ContentAny || content instanceof Y.ContentJSON) {
    return JSON.stringify(content.getContent()[at])
  }
  const encoder = new Y.UpdateEncoderV1()
  content.write(encoder, 0)
  return String(encoder.toUint8Array())
}

function unitsOf(struct: Struct) {
  if (struct instanceof Y.GC) {
    return Array.from({ length: struct.length }, () => 'gc')
  }
  if (!(struct instanceof Y.Item)) {
    return []
  }
  const { id, origin, rightOrigin, parent, parentSub, content } = struct
  const placed = !origin && !rightOrigin ? `${typeof parent === 'string' ? parent : idOf(parent as Y.ID | null)}/${parentSub ?? ''}` : ''
  return Array.from({ length: struct.length }, (_, at) => JSON.stringify([content.getRef(), at ? `${id.client}:${id.clock + at - 1}` : idOf(origin), idOf(rightOrigin), at ? '' : placed, contentAt(content, at)]))
}

function waitingIn(doc: Y.Doc): Waiting | undefined {
  const { pendingStructs, pendingDs } = doc.store
  if (!pendingStructs && !pendingDs) {
    return undefined
  }
  const units = new Map<string, string>()
  for (const struct of pendingStructs ? Y.decodeUpdateV2(pendingStructs.update).structs : []) {
    unitsOf(struct).forEach((unit, at) => units.set(`${struct.id.client}:${struct.id.clock + at}`, unit))
  }
  return { units, deletes: pendingDs ? Y.decodeUpdateV2(pendingDs).ds : Y.createDeleteSet() }
}

function sentBack(waiting: Waiting, struct: Struct) {
  const units = unitsOf(struct)
  return units.length > 0 && units.every((unit, at) => waiting.units.get(`${struct.id.client}:${struct.id.clock + at}`) === unit)
}

export function acceptedIfWhole(doc: Y.Doc, update: Uint8Array, waiting?: Waiting): Accepted | undefined {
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
  const own = structs.filter(struct => !(struct instanceof Y.Skip) && !(waiting && sentBack(waiting, struct)))
  for (const struct of own) {
    const { client, clock } = struct.id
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
  const missing = own.some(struct => struct instanceof Y.Item && !(found(struct, struct.origin) && found(struct, struct.rightOrigin) && (!(struct.parent instanceof Y.ID) || found(struct, struct.parent))))
  const ahead = (client: number, clock: number, len: number) => {
    const from = Math.max(clock, reachOf(client))
    return clock + len > from && !(waiting && holds(waiting.deletes, client, { clock: from, len: clock + len - from }))
  }
  const deletesAhead = [...ds.clients].some(([client, ranges]) => ranges.some(({ clock, len }) => ahead(client, clock, len)))
  return missing || inRing(waits) || deletesAhead ? undefined : { clients: [...new Set(own.map(struct => struct.id.client))], deletes: ds, synced: false }
}

export function acceptedSync(doc: Y.Doc, update: Uint8Array): Accepted | undefined {
  const accepted = acceptedIfWhole(doc, update, waitingIn(doc))
  return accepted && { ...accepted, synced: true }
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
      const accepted = type === SYNC_STEP_2 ? acceptedSync(document, payload) : acceptedIfWhole(document, payload)
      if (!accepted || !isPerson(context) || !accepted.clients.every(client => context.ids.has(client))) {
        throw closeError(SESSION_CLOSES.unapplied)
      }
      context.accepted = { ...accepted, synced: type === SYNC_STEP_2 }
    },
  }
}
