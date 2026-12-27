// Decides when a text saves: half a second after the last change and at most two seconds after the first, never while an op holds it, and again two seconds after a save asks to be tried later.
import type { Holder } from '../saving/proxy'
import type { Clock } from './ports'

export const DEBOUNCE_MS = 500
export const MAX_DEBOUNCE_MS = 2000
export const RETRY_MS = 2000

export function createAutosave({ clock, dirty, save }: { clock: Clock, dirty: () => boolean, save: (holder?: Holder) => void }) {
  let since: number | undefined
  let held = false
  let stopped = false
  let retry: Holder | undefined
  let cancelTimer = () => {}
  let cancelRetry = () => {}

  function fire() {
    cancelTimer()
    if (held) {
      return
    }
    const holder = retry
    since = undefined
    retry = undefined
    save(holder)
  }

  function schedule() {
    cancelTimer()
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, since! + MAX_DEBOUNCE_MS - clock.now()))
    cancelTimer = clock.after(wait, fire)
  }

  return {
    changed() {
      if (stopped || !dirty()) {
        return
      }
      since ??= clock.now()
      schedule()
    },
    later(holder: Holder) {
      if (stopped) {
        return
      }
      retry = holder
      cancelRetry()
      cancelRetry = clock.after(RETRY_MS, () => {
        since ??= clock.now()
        fire()
      })
    },
    hold(on: boolean) {
      held = on
      on || since === undefined || schedule()
    },
    stop() {
      stopped = true
      cancelTimer()
      cancelRetry()
    },
  }
}

export type Autosave = ReturnType<typeof createAutosave>
