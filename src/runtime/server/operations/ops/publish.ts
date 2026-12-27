// Publish: writes the live version's row from the room before the module publishes, settles the target on the live version after and puts its HTML in only if the publish changed it, and writes the row back if the publish fails, rebuilt from the room when the row was written for another version or HTML.
import type { Target } from '../../owner/core'
import type { Row } from '../../text/state-row'
import type { OpDescription } from '../op'
import { rebuilt, targetOf } from '../edit'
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
      if (!written) {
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
      const kept = before?.forVersion === target.version && before.htmlHash === core.texts.hash(target.html) ? before.y : undefined
      const y = kept ?? rebuilt(core, core.room().saved.y, target.html)
      kept || await core.reserve(y)
      await core.writeRow({ ...target, row: written }, y, target.html)
    },
    async after({ core }) {
      name = published ? await nameFor(core) : undefined
    },
    notice: () => published ? noticeOf('publish', name) : undefined,
  }
}
