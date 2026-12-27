// The cleaning rule's change: a copy of the state a save sent with the HTML the API stored put into it, the state and snapshot that copy holds, and only the difference, for the room.
import * as Y from 'yjs'
import type { Html, OwnerTexts } from '../owner/core'

export function cleaned(sent: Uint8Array, stored: Html, texts: Pick<OwnerTexts, 'replace'>) {
  const fork = new Y.Doc({ gc: false })
  Y.applyUpdate(fork, sent)
  const before = Y.encodeStateVector(fork)
  fork.transact(() => texts.replace(fork, stored))
  const result = { update: Y.encodeStateAsUpdate(fork, before), y: Y.encodeStateAsUpdate(fork), snapshot: Y.snapshot(fork) }
  fork.destroy()
  return result
}
