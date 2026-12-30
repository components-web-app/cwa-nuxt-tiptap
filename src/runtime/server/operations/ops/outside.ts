// Outside: a write that landed elsewhere, already in the API, becomes the room's text and its target, with "Changed outside the editor"; one that left the text as the room holds it, in whatever form the API stored it, only moves the target and its row, the room's state counting as saved only once that row is written.
import * as Y from 'yjs'
import type { Fresh, OwnerCore } from '../../owner/core'
import { lastSaved } from '../../saving/adopt'
import type { OpDescription } from '../op'
import { targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export async function movedOnly(core: OwnerCore, fresh: Extract<Fresh, { gone: false }>) {
  const { doc, saved, target: known } = core.room()
  const stored = fresh.html === lastSaved(saved.html, known)
  if (!stored && !core.texts.same(fresh.html, core.texts.toHtml(doc))) {
    return false
  }
  const target = targetOf(core, fresh)
  const now = stored ? saved : { y: Y.encodeStateAsUpdate(doc), snapshot: Y.snapshot(doc), html: fresh.html }
  core.retarget(target)
  core.log('moved', { kind: 'outside', version: fresh.version })
  const row = await core.writeRow(target, now.y, fresh.html)
  typeof row === 'string' || core.retarget({ ...target, row }, now)
  return true
}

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
