// The cleaning rule's change: a copy of the state a save sent with the HTML the API stored put into it, the state and snapshot that copy holds, only the difference, for the room, and that change as the server's own.
import * as Y from 'yjs'
import type { Html, OwnerTexts } from '../owner/core'
import { forkOf } from '../text/fork'
import { changeOf } from './contributors'

export function cleaned(sent: Uint8Array, stored: Html, texts: Pick<OwnerTexts, 'replace'>) {
  const fork = forkOf(sent)
  const before = Y.encodeStateVector(fork)
  const was = Y.snapshot(fork)
  fork.transact(() => texts.replace(fork, stored))
  const snapshot = Y.snapshot(fork)
  const result = { update: Y.encodeStateAsUpdate(fork, before), y: Y.encodeStateAsUpdate(fork), snapshot, change: changeOf(was, snapshot) }
  fork.destroy()
  return result
}
