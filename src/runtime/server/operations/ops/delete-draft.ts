// Delete draft: keeps the Delete and the state its cut save held for the text's rows, kept undone, and the live version's row written again to say so, read again and tried once more if refused, logged if it still goes unwritten, if the module refuses it while the draft is still there or the live version's row goes unwritten or may not have, then writes the live version's row from the room before the module deletes the draft, then settles the target on the live version and puts the live version's text into the room, the Delete's notice naming whoever the history names by then.
import * as Y from 'yjs'
import type { DeletedAt } from '../../../co-editing/protocol'
import type { OpContext, OpDescription } from '../op'
import { stateOf, targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

async function writeLiveOnce(core: OpContext['core']) {
  const live = await core.fresh(core.text.iri)
  if (live.gone) {
    return 'gone'
  }
  const state = stateOf(core)
  return core.writeRow(targetOf(core, live), state.y, state.html)
}

async function writeLive(core: OpContext['core'], opId: string) {
  const first = await writeLiveOnce(core).catch(() => 'failed' as const)
  const written = first === 'refused' ? await writeLiveOnce(core).catch(() => 'failed' as const) : first
  typeof written === 'string' && written !== 'gone' && core.log('undone unwritten', { op: opId, written })
}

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
        written === 'unknown' && await writeLive(core, started.opId)
        throw new Error('unwritten')
      }
    },
    async failed({ core }, answered) {
      const draft = answered && kept ? await core.fresh(core.room().target.iri).catch(() => undefined) : undefined
      if (kept && draft?.gone === false) {
        core.deleted({ ...kept, notice: noticeOf('delete'), undone: true })
        await writeLive(core, kept.opId)
      }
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
