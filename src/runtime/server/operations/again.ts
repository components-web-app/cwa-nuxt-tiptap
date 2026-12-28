// Reads a text again a while after an op whose edit wasn't saved, its live version when its draft went, so a change the API already holds still reaches the room as an outside op, and spaces out the tries of an outside op that took nothing in: 2 s, then each wait twice the last, five times at most.
import { RETRY_MS } from '../owner/autosave'
import type { Fresh, OwnerCore } from '../owner/core'
import { latest, settledRead } from '../owner/reads'

const OUTSIDE_TRIES = 5

export function readAgain(core: OwnerCore, outside: (fresh: Extract<Fresh, { gone: false }>) => void, gone: () => void) {
  core.clock.after(RETRY_MS, () => {
    settledRead(core.room, iri => latest(core.fresh, iri, core.text.iri).then(read => read.fresh)).then((fresh) => {
      if (fresh) {
        fresh.gone ? gone() : fresh.html !== core.room().saved.html && outside(fresh)
      }
    }, () => {})
  })
}

export const outsideWait = (tries: number) => tries <= OUTSIDE_TRIES ? RETRY_MS * 2 ** (tries - 1) : undefined
