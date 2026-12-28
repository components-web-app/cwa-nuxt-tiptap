// Outside: a write that landed elsewhere, already in the API, becomes the room's text and its target, with "Changed outside the editor"; one that left the text as the room holds it only moves the target and its row, and one whose row, written for that version and its HTML, holds only what the room holds, such as the room's own save whose answer hasn't come back, is no change: the target moves on to it, as its last save.
import * as Y from 'yjs'
import type { Fresh, OwnerCore } from '../../owner/core'
import { lastSaved } from '../../saving/adopt'
import { holdsAll } from '../../text/holds'
import type { OpDescription } from '../op'
import { targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export async function movedOnly(core: OwnerCore, fresh: Extract<Fresh, { gone: false }>) {
  const { doc, saved, target: known } = core.room()
  const stored = fresh.html === lastSaved(saved.html, known)
  if (!stored && fresh.html !== core.texts.toHtml(doc)) {
    return false
  }
  const target = targetOf(core, fresh)
  const now = stored ? saved : { y: Y.encodeStateAsUpdate(doc), snapshot: Y.snapshot(doc), html: fresh.html }
  core.retarget(target, now)
  core.log('moved', { kind: 'outside', version: fresh.version })
  const row = await core.writeRow(target, now.y, fresh.html)
  typeof row === 'string' || core.retarget({ ...target, row }, now)
  return true
}

export function pastOfRoom(core: OwnerCore, fresh: Extract<Fresh, { gone: false }>) {
  const { row, iri, version, html } = fresh
  const { doc, target } = core.room()
  if (!row || row.forVersion !== version || row.htmlHash !== core.texts.hash(html) || !holdsAll(doc, row.y)) {
    return false
  }
  if (iri !== target.iri || version > target.version) {
    const saved = new Y.Doc({ gc: false })
    Y.applyUpdate(saved, row.y)
    core.retarget(targetOf(core, fresh), { y: row.y, snapshot: Y.snapshot(saved), html })
    saved.destroy()
  }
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
