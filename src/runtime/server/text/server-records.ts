// Refuses a window's message over 1 MB, or one whose update writes to or deletes from the records only the server keeps in a shared text.
import * as Y from 'yjs'
import type { Connection, Document, Extension } from '@hocuspocus/server'
import { STORED } from './shared-field'
import { OUTSIDE } from '../../co-editing/replaced'
import { FORBIDDEN } from '../../co-editing/shared-text'
import { refuse } from '../access/refuse'

export const MESSAGE_LIMIT = 1024 * 1024
const RECORDS = [STORED, OUTSIDE]
const SYNC_STEP_1 = 0

type Struct = Y.Item | Y.GC | Y.Skip
type Root = string | undefined | null

function forbidden(connection?: Connection) {
  connection && refuse(connection)
  return Object.assign(new Error('Forbidden'), { code: FORBIDDEN, reason: 'Forbidden' })
}

function covering(structs: Struct[] | undefined, clock: number) {
  let [low, high] = [0, (structs?.length ?? 0) - 1]
  while (low <= high) {
    const middle = (low + high) >> 1
    const struct = structs![middle]!
    if (clock < struct.id.clock) {
      high = middle - 1
    }
    else if (clock >= struct.id.clock + struct.length) {
      low = middle + 1
    }
    else {
      return middle
    }
  }
  return -1
}

function rootOfType(type: Y.AbstractType<unknown>, doc: Document): Root {
  let root = type
  while (root._item) {
    root = root._item.parent as Y.AbstractType<unknown>
  }
  return RECORDS.find(name => doc.share.get(name) === root) ?? ''
}

function writesRecords(doc: Document, update: Uint8Array) {
  const { structs, ds } = Y.decodeUpdate(update)
  const incoming = new Map<number, Struct[]>()
  structs.forEach(struct => incoming.has(struct.id.client) ? incoming.get(struct.id.client)!.push(struct) : incoming.set(struct.id.client, [struct]))
  const roots = new Map<Y.Item, Root>()

  function held(id: Y.ID) {
    const structs = doc.store.clients.get(id.client) as Struct[] | undefined
    const index = covering(structs, id.clock)
    return index < 0 ? undefined : structs![index]
  }

  function rootAt(id: Y.ID | null): Root {
    if (!id) {
      return undefined
    }
    const ours = held(id)
    if (ours) {
      return ours instanceof Y.Item && ours.parent ? rootOfType(ours.parent as Y.AbstractType<unknown>, doc) : undefined
    }
    const sent = incoming.get(id.client)
    const index = covering(sent, id.clock)
    const struct = index < 0 ? undefined : sent![index]
    return struct instanceof Y.Item ? rootOf(struct) : struct instanceof Y.GC ? undefined : null
  }

  function rootOf(item: Y.Item): Root {
    if (!roots.has(item)) {
      const parent = item.parent as unknown as string | Y.ID | null
      roots.set(item, typeof parent === 'string' ? parent : parent ? rootOfContent(parent) : rootAt(item.origin))
    }
    return roots.get(item)
  }

  function rootOfContent(parent: Y.ID): Root {
    const ours = held(parent)
    if (ours) {
      return ours instanceof Y.Item && ours.content instanceof Y.ContentType ? rootOfType(ours.content.type, doc) : undefined
    }
    return rootAt(parent)
  }

  const known = (client: number) => {
    const sent = incoming.get(client)
    const ours = Y.getState(doc.store, client)
    const last = sent?.at(-1)
    return sent?.[0] && sent[0].id.clock <= ours ? Math.max(ours, last!.id.clock + last!.length) : ours
  }

  const inserts = structs.some(struct => struct instanceof Y.Item && (rootOf(struct) === null || RECORDS.includes(rootOf(struct)!)))
  return inserts || [...ds.clients].some(([client, ranges]) => ranges.some(({ clock, len }) => {
    if (clock + len > known(client)) {
      return true
    }
    const structs = (doc.store.clients.get(client) ?? []) as Struct[]
    for (let index = covering(structs, clock); index >= 0 && index < structs.length && structs[index]!.id.clock < clock + len; index++) {
      const struct = structs[index]!
      if (struct instanceof Y.Item && !struct.deleted && RECORDS.includes(rootOfType(struct.parent as Y.AbstractType<unknown>, doc)!)) {
        return true
      }
    }
    return false
  }))
}

export function guardServerRecords(): Extension {
  return {
    async beforeHandleMessage({ update, connection }) {
      if (update.byteLength > MESSAGE_LIMIT) {
        throw forbidden(connection)
      }
    },
    async beforeSync({ document, type, payload, connection }) {
      if (type !== SYNC_STEP_1 && writesRecords(document, payload)) {
        throw forbidden(connection)
      }
    },
  }
}
