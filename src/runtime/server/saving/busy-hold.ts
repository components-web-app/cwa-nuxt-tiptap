// Holds a shared text read-only for every window while one window's Publish, Delete or Add runs, until that window releases it or closes, or 30 seconds pass on this server, has each other server save its typing once held, and once flushed keeps it from being saved until then, in this server's state beside the text's records.
import { randomUUID } from 'node:crypto'
import { mineOf, setMine, statesOf } from '../text/server-state'
import type { ServerStates } from '../text/server-state'
import type { HoldReason } from '../../co-editing/records'

export const HOLD_MS = 30_000

export function createBusyHold<Window extends object>(states: ServerStates, { now = () => Date.now(), free = () => {}, held = () => {} }: { now?: () => number, free?: () => void, held?: () => void } = {}) {
  const taken = new Map<Window, string>()
  const ends = new Map<string, ReturnType<typeof setTimeout>>()
  const asked = new Map<Window, HoldReason | false>()
  const closed = new WeakSet<Window>()
  const all = () => statesOf(states).flatMap(({ holds }) => Object.values(holds))
  const saves = () => !all().some(hold => hold.flushed)
  let saving = saves()
  const heldElsewhere = () => statesOf(states, { others: true }).some(({ holds }) => Object.keys(holds).length > 0)
  let holding = heldElsewhere()

  function freeOnceSaving() {
    const was = saving
    saving = saves()
    !was && saving && free()
    const wasHeld = holding
    holding = heldElsewhere()
    !wasHeld && holding && held()
  }

  states.on('change', freeOnceSaving)

  function end(key: string) {
    clearTimeout(ends.get(key))
    ends.delete(key)
    const { [key]: ended, ...holds } = mineOf(states).holds
    ended && setMine(states, { holds })
  }

  function release(window: Window) {
    const key = taken.get(window)
    taken.delete(window)
    key && end(key)
  }

  return {
    ask(window: Window, reason: HoldReason | false) {
      asked.set(window, reason)
      reason || release(window)
    },
    take(window: Window, reason: HoldReason) {
      if (closed.has(window) || asked.get(window) !== reason) {
        return
      }
      const key = taken.get(window) ?? randomUUID()
      taken.set(window, key)
      clearTimeout(ends.get(key))
      const timer = setTimeout(() => end(key), HOLD_MS)
      timer.unref?.()
      ends.set(key, timer)
      setMine(states, { holds: { ...mineOf(states).holds, [key]: { reason, until: now() + HOLD_MS } } })
    },
    close(window: Window) {
      closed.add(window)
      asked.delete(window)
      release(window)
    },
    flushed() {
      const holds = mineOf(states).holds
      setMine(states, { holds: Object.fromEntries(Object.entries(holds).map(([key, hold]) => [key, { ...hold, flushed: true as const }])) })
    },
    held: () => all().length > 0,
    saves,
    stop() {
      ends.forEach(timer => clearTimeout(timer))
      ends.clear()
      states.off('change', freeOnceSaving)
    },
  }
}
