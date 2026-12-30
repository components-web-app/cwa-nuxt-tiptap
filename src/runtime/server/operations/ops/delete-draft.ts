// Delete draft: keeps the Delete and the state its cut save held for the text's rows, kept undone if the module refuses it or the live version's row goes unwritten, then writes the live version's row from the room before the module deletes the draft, then settles the target on the live version and puts the live version's text into the room, the Delete's notice naming whoever the history names by then.
import * as Y from 'yjs'
import type { DeletedAt } from '../../../co-editing/protocol'
import type { OpDescription } from '../op'
import { stateOf, targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export function deleteDraftOp(): OpDescription {
  let deleted = false
  let name: string | undefined
  let kept: DeletedAt | undefined
  return {
    kind: 'delete',
    saveFirst: true,
    action: 'go',
    async before({ core, started, ops }) {
      const live = await core.fresh(core.text.iri)
      if (live.gone) {
        throw new Error('gone')
      }
      kept = { ops, opId: started.opId, saved: Y.encodeStateVector(core.room().saved.snapshot.sv) }
      core.deleted({ ...kept, notice: noticeOf('delete') })
      const state = stateOf(core)
      const written = await core.writeRow(targetOf(core, live), state.y, state.html)
      if (typeof written === 'string') {
        core.deleted({ ...kept, notice: noticeOf('delete'), undone: true })
        throw new Error('unwritten')
      }
    },
    async failed({ core }, answered) {
      answered && kept && core.deleted({ ...kept, notice: noticeOf('delete'), undone: true })
    },
    async edit({ core }) {
      const fresh = await core.fresh(core.text.iri)
      if (fresh.gone) {
        return undefined
      }
      deleted = true
      core.retarget({ ...targetOf(core, fresh), draft: false })
      name = await nameFor(core)
      kept && core.deleted({ ...kept, notice: noticeOf('delete', name) })
      return { html: fresh.html }
    },
    notice: () => deleted ? noticeOf('delete', name) : undefined,
    deletedDraft: () => deleted,
  }
}
