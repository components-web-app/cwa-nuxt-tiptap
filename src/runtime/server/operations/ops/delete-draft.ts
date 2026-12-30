// Delete draft: keeps the Delete, its notice and the state its cut save held for the text's rows, then writes the live version's row from the room before the module deletes the draft, then settles the target on the live version and puts the live version's text into the room.
import * as Y from 'yjs'
import type { OpDescription } from '../op'
import { stateOf, targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export function deleteDraftOp(): OpDescription {
  let deleted = false
  let name: string | undefined
  return {
    kind: 'delete',
    saveFirst: true,
    action: 'go',
    async before({ core, started, ops }) {
      const live = await core.fresh(core.text.iri)
      if (live.gone) {
        throw new Error('gone')
      }
      name = await nameFor(core)
      core.term.check()
      core.deleted({ ops, opId: started.opId, notice: noticeOf('delete', name), saved: Y.encodeStateVector(core.room().saved.snapshot.sv) })
      const state = stateOf(core)
      const written = await core.writeRow(targetOf(core, live), state.y, state.html)
      if (typeof written === 'string') {
        throw new Error('unwritten')
      }
    },
    async edit({ core }) {
      const fresh = await core.fresh(core.text.iri)
      if (fresh.gone) {
        return undefined
      }
      deleted = true
      core.retarget({ ...targetOf(core, fresh), draft: false })
      return { html: fresh.html }
    },
    notice: () => deleted ? noticeOf('delete', name) : undefined,
    deletedDraft: () => deleted,
  }
}
