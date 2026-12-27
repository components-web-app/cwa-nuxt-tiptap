// What a text's owner does each renewal once nobody is on the text and no op runs: saves what is unsaved, keeps a text it could not save for 10 minutes and then warns, naming it, and otherwise marks it for compaction if it is large and lets it go.
import { createHolding } from '../saving/holding'
import type { SaveOutcome } from './core'
import { RENEW_MS } from './lease'
import type { Clock } from './ports'

export function createNobodyHere({ clock, present, stillHere, busy, dirty, save, mark, release, warn, log }: {
  clock: Clock
  present: () => boolean
  stillHere: () => Promise<void>
  busy: () => boolean
  dirty: () => boolean
  save: () => Promise<SaveOutcome>
  mark: () => Promise<void>
  release: () => Promise<void>
  warn: () => void
  log: () => void
}) {
  const self = {}
  const holding = createHolding<object>({ idle: () => !present(), unload: () => {
    warn()
    release()
  }, after: clock.after })
  let kept = false
  let stopTick = () => {}
  let running = false

  function forget() {
    holding.forget(self)
    kept = false
  }

  function tick() {
    stopTick = clock.after(RENEW_MS, async () => {
      if (!running) {
        return
      }
      tick()
      await stillHere()
      present() && kept && forget()
      if (present() || busy() || !running) {
        return
      }
      const outcome = dirty() ? await save() : 'nothing'
      if (outcome !== 'nothing' && outcome !== 'saved') {
        kept || log()
        kept = kept || holding.holds(self)
        return
      }
      if (present() || busy() || !running) {
        return
      }
      await mark()
      if (present() || busy()) {
        return
      }
      await release()
    })
  }

  return {
    start() {
      running = true
      tick()
    },
    stop() {
      running = false
      stopTick()
      forget()
    },
  }
}
