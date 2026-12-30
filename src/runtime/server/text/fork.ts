// Makes the server's own copies of a text's state, whole or as it was at a snapshot, each written under an editor ID no grant names.
import type * as Y from 'yjs'
import { copyAt, copyOf } from '../../co-editing/copy'
import { newClientId } from '../access/grants'

export function forkOf(state: Y.Doc | Uint8Array) {
  const fork = copyOf(state)
  fork.clientID = newClientId()
  return fork
}

export function forkAt(doc: Y.Doc, snapshot: Y.Snapshot, clientId = newClientId()) {
  const fork = copyAt(copyOf(doc), snapshot)
  fork.clientID = clientId
  return fork
}
