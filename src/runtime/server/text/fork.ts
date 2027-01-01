// Makes the server's own copies of a text's state, whole or as it was at a snapshot, each written under an editor ID no grant names, and draws the ID an operation's edit is written under, above every seed's and below every one keys or windows type under, so the edit's words go before anything typed at the same place.
import { webcrypto } from 'node:crypto'
import type * as Y from 'yjs'
import { copyAt, copyOf } from '../../co-editing/copy'
import { newClientId } from '../access/grants'

export const ABOVE_SEEDS = 2 ** 32
export const KEYS_FROM = 2 ** 51
const SPAN = BigInt(KEYS_FROM - ABOVE_SEEDS)

export function belowIssued(doc: Y.Doc, bytes = () => webcrypto.getRandomValues(new Uint8Array(8))) {
  for (;;) {
    const drawn = bytes()
    const id = ABOVE_SEEDS + Number(new DataView(drawn.buffer, drawn.byteOffset, 8).getBigUint64(0) % SPAN)
    if (!doc.store.clients.has(id)) {
      return id
    }
  }
}

export function forkOf(state: Y.Doc | Uint8Array, clientId = newClientId()) {
  const fork = copyOf(state)
  fork.clientID = clientId
  return fork
}

export function forkAt(doc: Y.Doc, snapshot: Y.Snapshot, clientId = newClientId()) {
  const fork = copyAt(copyOf(doc), snapshot)
  fork.clientID = clientId
  return fork
}
