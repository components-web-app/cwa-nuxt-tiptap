// Tells how long this window's own requests to the site's server have gone unanswered: a loader after 2 s, then a waiting notice after 8 s.
import { ref } from 'vue'

export const LOADER_MS = 2000
export const WAITING_MS = 8000
export const WAITING_TEXT = 'Waiting for the server…'

export type LadderStage = 'none' | 'loader' | 'waiting'

export function requestLadder() {
  const stage = ref<LadderStage>('none')
  const started = new Map<string, number>()
  const timers = new Map<string, ReturnType<typeof setTimeout>[]>()

  function restage() {
    const oldest = Math.min(...started.values())
    const waited = Date.now() - oldest
    stage.value = !started.size ? 'none' : waited >= WAITING_MS ? 'waiting' : waited >= LOADER_MS ? 'loader' : 'none'
  }

  function end(key: string) {
    timers.get(key)?.forEach(clearTimeout)
    timers.delete(key)
    started.delete(key)
    restage()
  }

  return {
    stage,
    begin(key: string) {
      if (started.has(key)) {
        return
      }
      started.set(key, Date.now())
      timers.set(key, [setTimeout(restage, LOADER_MS), setTimeout(restage, WAITING_MS)])
    },
    end,
    pending: (key: string) => started.has(key),
    clear: () => [...started.keys()].forEach(end),
  }
}
