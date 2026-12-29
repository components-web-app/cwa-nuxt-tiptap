// Makes the server's own copies of a text's state, each written under an editor ID no grant names.
import type * as Y from 'yjs'
import { copyOf } from '../../co-editing/copy'
import { newClientId } from '../access/grants'

export function forkOf(state: Y.Doc | Uint8Array) {
  const fork = copyOf(state)
  fork.clientID = newClientId()
  return fork
}
