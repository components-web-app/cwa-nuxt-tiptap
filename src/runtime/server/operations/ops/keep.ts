// Keep mine: puts the text a window held at the lock back into the room as an edit for everyone, saved as that person, with "X kept their version".
import * as Y from 'yjs'
import type { OpDescription } from '../op'
import { nameFor, noticeOf } from '../notice'

export function keepOp(): OpDescription {
  let kept = false
  let name: string | undefined
  return {
    kind: 'keep',
    saveFirst: true,
    action: 'none',
    async edit({ core, started }) {
      if (started.op?.kind !== 'keep') {
        return undefined
      }
      const copy = new Y.Doc({ gc: false })
      Y.applyUpdate(copy, started.op.update)
      const html = core.texts.toHtml(copy)
      copy.destroy()
      kept = html !== core.texts.toHtml(core.room().doc)
      return kept ? { html } : undefined
    },
    async after({ core }) {
      name = kept ? await nameFor(core) : undefined
    },
    notice: () => kept ? noticeOf('keep', name) : undefined,
  }
}
