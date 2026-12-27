// Delete draft: once the module deletes the draft, settles the target on the live version and puts the live version's text into the room.
import type { OpDescription } from '../op'
import { targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export function deleteDraftOp(): OpDescription {
  let deleted = false
  let name: string | undefined
  return {
    kind: 'delete',
    saveFirst: true,
    action: 'go',
    async edit({ core }) {
      const fresh = await core.fresh(core.text.iri)
      if (fresh.gone) {
        return undefined
      }
      deleted = true
      core.retarget({ ...targetOf(core, fresh), draft: false })
      return { html: fresh.html }
    },
    async after({ core }) {
      name = deleted ? await nameFor(core) : undefined
    },
    notice: () => deleted ? noticeOf('delete', name) : undefined,
  }
}
