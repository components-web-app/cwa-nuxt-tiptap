// Refuse: takes a typist who may no longer edit's unsaved changes out of the room for everyone, with whatever other windows typed inside them.
import type { OpDescription } from '../op'
import { noticeOf } from '../notice'

export function refuseOp(): OpDescription {
  let removed = false
  return {
    kind: 'refuse',
    saveFirst: false,
    action: 'none',
    takesOutTyping: true,
    async edit({ started }) {
      const undo = started.refused?.undo
      removed = !!undo?.length
      return removed ? { update: undo! } : undefined
    },
    notice: () => removed ? noticeOf('refuse') : undefined,
  }
}
