// Reads a text again a while after an op whose edit wasn't saved, so a change the API already holds still reaches the room as an outside op.
import { RETRY_MS } from '../owner/autosave'
import type { Fresh, OwnerCore } from '../owner/core'
import { settledRead } from '../owner/reads'

export function readAgain(core: OwnerCore, outside: (fresh: Extract<Fresh, { gone: false }>) => void, gone: () => void) {
  core.clock.after(RETRY_MS, () => {
    settledRead(core.room, core.fresh).then((fresh) => {
      if (fresh) {
        fresh.gone ? gone() : fresh.html !== core.room().saved.html && outside(fresh)
      }
    }, () => {})
  })
}
