// Restore: once the module restores a version, puts the restored text into the room when that version is the one being edited, and changes nothing when it isn't.
import type { OpDescription } from '../op'
import { targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export function restoreOp(): OpDescription {
  let restored = false
  let name: string | undefined
  return {
    kind: 'restore',
    saveFirst: true,
    action: 'go',
    async edit({ core, started }) {
      const target = core.room().target
      const iri = started.op?.kind === 'restore' ? started.op.targetIri : undefined
      if (iri !== target.iri && iri !== core.text.iri) {
        return undefined
      }
      const fresh = await core.fresh(target.iri)
      if (fresh.gone) {
        return undefined
      }
      restored = true
      core.retarget(targetOf(core, fresh))
      return { html: fresh.html }
    },
    async after({ core }) {
      name = restored ? await nameFor(core) : undefined
    },
    notice: () => restored ? noticeOf('restore', name) : undefined,
  }
}
