// Refuse: takes a typist who may no longer edit's unsaved changes out of the room for everyone, with whatever other windows typed inside them, putting back what they erased only when every copy it was built on had seen the room as loaded and the last op's edit, and never what a landed save holds erased or someone else still connected erased too.
import * as Y from 'yjs'
import { copiesOf } from '../../../co-editing/delete-sets'
import type { OwnerCore } from '../../owner/core'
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

export const takeOut = (core: OwnerCore, refused: NonNullable<Started['refused']>): Change => refused.undo.length ? { update: refused.undo, strip: copiesOf(refused.copies, Y.mergeDeleteSets([core.erasedBesides(refused.conn), core.room().saved.snapshot.ds])) } : undefined

export function refuseOp(): OpDescription {
  let removed = false
  return {
    kind: 'refuse',
    saveFirst: false,
    action: 'none',
    takesOutTyping: true,
    async edit({ core, started }) {
      const change = started.refused && takeOut(core, started.refused)
      removed = !!change
      return change
    },
    notice: () => removed ? noticeOf('refuse') : undefined,
  }
}
