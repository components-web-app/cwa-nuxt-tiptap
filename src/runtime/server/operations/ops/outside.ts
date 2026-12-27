// Outside: a write that landed elsewhere, already in the API, becomes the room's text and its target, with "Changed outside the editor".
import type { OpDescription } from '../op'
import { targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export function outsideOp(): OpDescription {
  let name: string | undefined
  return {
    kind: 'outside',
    saveFirst: false,
    action: 'none',
    async edit({ core, started }) {
      const fresh = started.outside!
      core.retarget(targetOf(core, fresh))
      return { html: fresh.html }
    },
    async after({ core }) {
      name = await nameFor(core)
    },
    notice: () => noticeOf('outside', name),
  }
}
