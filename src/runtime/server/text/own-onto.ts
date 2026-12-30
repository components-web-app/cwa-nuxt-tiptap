// Puts a window's own update onto a text's room as it is now, its structs and deletes merged by Yjs, the same update again being no change, or nothing when it doesn't apply whole or any of its words would go in deleted.
import * as Y from 'yjs'
import { copyOf } from '../../co-editing/copy'
import { holdsAll } from './holds'

export type OwnOnto = { update: Uint8Array } | 'held' | undefined

function lostIn(after: Y.Doc, own: Uint8Array) {
  const { structs, ds } = Y.decodeUpdate(own)
  const now = Y.snapshot(after).ds
  const lost = (id: Y.ID) => Y.isDeleted(now, id) && !Y.isDeleted(ds, id)
  return structs.some(struct => struct instanceof Y.Item && Array.from({ length: struct.length }, (_, at) => Y.createID(struct.id.client, struct.id.clock + at)).some(lost))
}

export function ownOnto(room: Y.Doc, own: Uint8Array): OwnOnto {
  try {
    if (holdsAll(room, own)) {
      return 'held'
    }
    const after = copyOf(room, own)
    const whole = !after.store.pendingStructs && !after.store.pendingDs && !lostIn(after, own)
    after.destroy()
    return whole ? { update: own } : undefined
  }
  catch {
    return undefined
  }
}
