// Publish: writes the live version's row from the room before the module publishes, settles the target on the live version after and puts its HTML in only if the publish changed it, and if the publish fails puts the live version's row back as it was, or, when that row was written for another version or HTML or there was none, writes the live HTML as a lineage of its own.
import type { Target } from '../../owner/core'
import type { Row } from '../../text/state-row'
import type { OpDescription } from '../op'
import { targetOf } from '../edit'
import { nameFor, noticeOf } from '../notice'

export function publishOp(): OpDescription {
  let live: { target: Target, written: Row, before: Row | undefined } | undefined
  let published = false
  let name: string | undefined
  return {
    kind: 'publish',
    saveFirst: true,
    action: 'go',
    async before({ core, cut }) {
      const fresh = await core.fresh(core.text.iri)
      if (fresh.gone) {
        throw new Error('gone')
      }
      const target = { ...targetOf(core, fresh), draft: false }
      const written = await core.writeRow(target, core.room().saved.y, cut.stored)
      if (typeof written === 'string') {
        throw new Error('unwritten')
      }
      live = { target, written, before: fresh.row }
    },
    async edit({ core, cut }) {
      published = true
      const fresh = await core.fresh(core.text.iri)
      if (fresh.gone) {
        return undefined
      }
      core.retarget({ ...targetOf(core, fresh), draft: false })
      return fresh.html === cut.stored ? undefined : { html: fresh.html }
    },
    async failed({ core }) {
      const { target, written, before } = live!
      const back = { ...target, row: written }
      if (before?.forVersion === target.version && before.htmlHash === core.texts.hash(target.html)) {
        await core.restoreRow(back, before)
        return
      }
      await core.writeRow(back, core.texts.seed(target.html), target.html, await core.apart())
    },
    async after({ core }) {
      name = published ? await nameFor(core) : undefined
    },
    notice: () => published ? noticeOf('publish', name) : undefined,
  }
}
