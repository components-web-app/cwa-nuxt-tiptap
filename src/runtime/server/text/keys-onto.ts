// Puts the keys a window typed onto an earlier state of a text's room onto the room as it is now: the change from that state to the window's HTML, made in a copy of the room at that state under an editor ID below every issued one and above every op edit's, so the keys go in after an op's words at their place and before anything typed there since rather than inside it, the same ID for the same state and HTML so a repeat is no change, or nothing when the room doesn't hold that state whole or the change would go in with any of its words deleted.
import { createHash } from 'node:crypto'
import * as Y from 'yjs'
import { copyOf } from '../../co-editing/copy'
import type { Html, OwnerTexts } from '../owner/core'
import { ISSUED_FROM } from '../access/grants'
import { forkAt, KEYS_FROM } from './fork'
import { holdsAll } from './holds'

export type KeysOnto = { update: Uint8Array } | 'held' | undefined

const SPAN = BigInt(ISSUED_FROM - KEYS_FROM)

function idFor(onto: Uint8Array, snapshot: Y.Snapshot, html: Html) {
  let digest = createHash('sha256').update('cwa:keys-onto:v3').update(onto).update(JSON.stringify(html)).digest()
  for (;;) {
    const id = KEYS_FROM + Number(digest.readBigUInt64BE(0) % SPAN)
    if (!snapshot.sv.has(id)) {
      return id
    }
    digest = createHash('sha256').update(digest).digest()
  }
}

function deletedIn(ds: Y.Snapshot['ds'], client: number, clock: number, len: number) {
  for (let at = clock; at < clock + len; at++) {
    if (!Y.isDeleted(ds, Y.createID(client, at))) {
      return false
    }
  }
  return true
}

function holdsState(room: Y.Doc, onto: Y.Snapshot) {
  const sv = Y.decodeStateVector(Y.encodeStateVector(room))
  const ds = Y.snapshot(room).ds
  let whole = [...onto.sv].every(([client, clock]) => (sv.get(client) ?? 0) >= clock)
  onto.ds.clients.forEach((ranges, client) => {
    whole &&= ranges.every(({ clock, len }) => deletedIn(ds, client, clock, len))
  })
  return whole
}

function typedOn(room: Y.Doc, onto: Uint8Array, html: Html) {
  try {
    const snapshot = Y.decodeSnapshot(onto)
    if (!holdsState(room, snapshot)) {
      return undefined
    }
    const at = forkAt(room, snapshot, idFor(onto, snapshot, html))
    return at.store.pendingStructs || at.store.pendingDs ? (at.destroy(), undefined) : at
  }
  catch {
    return undefined
  }
}

function lostIn(room: Y.Doc, at: Y.Doc, update: Uint8Array) {
  const after = copyOf(room, update)
  const kept = Y.snapshot(at).ds
  const now = Y.snapshot(after).ds
  const lost = (after.store.clients.get(at.clientID) ?? []).some(struct => struct instanceof Y.Item && !Y.isDeleted(kept, struct.id) && Y.isDeleted(now, struct.id))
  after.destroy()
  return lost
}

export function keysOnto(room: Y.Doc, onto: Uint8Array, html: Html, texts: Pick<OwnerTexts, 'replace'>): KeysOnto {
  const at = typedOn(room, onto, html)
  if (!at) {
    return undefined
  }
  let update: Uint8Array | undefined
  const take = (made: Uint8Array) => {
    update = made
  }
  at.on('update', take)
  at.transact(() => texts.replace(at, html))
  at.off('update', take)
  const made = update
  const lost = !!made && !holdsAll(room, made) && lostIn(room, at, made)
  at.destroy()
  if (lost) {
    return undefined
  }
  return made && !holdsAll(room, made) ? { update: made } : 'held'
}
