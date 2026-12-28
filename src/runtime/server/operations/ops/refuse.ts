// Refuse: takes a typist who may no longer edit's unsaved changes out of the room for everyone, with whatever other windows typed inside them, putting back what they erased only when every copy it was built on had seen the room as loaded and the last op's edit.
import * as Y from 'yjs'
import type { Change, Edited } from '../edit'
import type { OpDescription, Started } from '../op'
import { noticeOf } from '../notice'
import { missed } from './keep'

function sawLoad(seen: Uint8Array, loaded: Uint8Array) {
  try {
    return Y.snapshotContainsUpdate(Y.decodeSnapshot(seen), loaded)
  }
  catch {
    return false
  }
}

export function withoutStalePutBacks(refused: NonNullable<Started['refused']>, last: Edited | undefined, loaded: Uint8Array) {
  if (refused.undo.length && !refused.seen.every(seen => sawLoad(seen, loaded) && !missed(seen, last))) {
    refused.undo = Y.diffUpdate(refused.undo, Y.encodeStateVectorFromUpdate(refused.undo))
  }
}

export const takeOut = (refused: NonNullable<Started['refused']>): Change => refused.undo.length ? { update: refused.undo } : undefined

export function refuseOp(): OpDescription {
  let removed = false
  return {
    kind: 'refuse',
    saveFirst: false,
    action: 'none',
    takesOutTyping: true,
    async edit({ started }) {
      const change = started.refused && takeOut(started.refused)
      removed = !!change
      return change
    },
    notice: () => removed ? noticeOf('refuse') : undefined,
  }
}
