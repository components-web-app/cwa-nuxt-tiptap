// Keep mine: puts the text a window held at the lock back into the room as an edit for everyone, saved as that person, with "X kept their version", unless the window decided it before the last op's edit reached it, or before a change from outside its first save met.
import * as Y from 'yjs'
import { anyDeleted } from '../../../co-editing/delete-sets'
import { forkOf } from '../../text/fork'
import type { Edited } from '../edit'
import type { OpDescription } from '../op'
import { nameFor, noticeOf } from '../notice'

export function missed(seen: Uint8Array, last: Edited | undefined) {
  if (!last) {
    return false
  }
  let window: Y.Snapshot
  try {
    window = Y.decodeSnapshot(seen)
  }
  catch {
    return true
  }
  const prior = Y.decodeSnapshot(last.prior)
  const after = last.state.snapshot
  return [...after.sv].some(([client, clock]) => clock > (prior.sv.get(client) ?? 0) && (window.sv.get(client) ?? 0) < clock)
    || anyDeleted(after.ds, id => !Y.isDeleted(prior.ds, id) && !Y.isDeleted(window.ds, id))
}

export function keepOp(): OpDescription {
  let kept = false
  let name: string | undefined
  return {
    kind: 'keep',
    saveFirst: true,
    action: 'none',
    async edit({ core, started, cut }) {
      if (started.op?.kind !== 'keep' || !cut.landed) {
        return undefined
      }
      const copy = forkOf(started.op.update)
      const html = core.texts.toHtml(copy)
      copy.destroy()
      kept = html !== core.texts.toHtml(core.room().doc)
      return kept ? { html } : undefined
    },
    async after({ core }) {
      name = kept ? await nameFor(core) : undefined
    },
    notice: () => kept ? noticeOf('keep', name) : undefined,
  }
}
