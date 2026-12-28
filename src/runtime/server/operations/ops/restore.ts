// Restore: once the module restores a version, puts the restored text into the room when that version is the one being edited, and changes nothing when it isn't; a draft deleted outside the editor meanwhile leaves the text where it now is, with the notice of a change from outside.
import { latest } from '../../owner/reads'
import type { OpDescription } from '../op'
import { targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export function restoreOp(): OpDescription {
  let restored: 'restore' | 'outside' | undefined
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
      const first = await core.fresh(target.iri)
      const fresh = first.gone ? (await latest(core.fresh, core.text.iri, core.text.iri)).fresh : first
      if (fresh.gone) {
        return undefined
      }
      restored = first.gone ? 'outside' : 'restore'
      core.retarget(targetOf(core, fresh))
      return { html: fresh.html }
    },
    async after({ core }) {
      name = restored ? await nameFor(core) : undefined
    },
    notice: () => restored && noticeOf(restored, name),
  }
}
