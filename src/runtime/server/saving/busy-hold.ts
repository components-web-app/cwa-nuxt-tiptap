// Holds a shared text read-only for every window while one window's Publish, Delete or Add runs, until that window releases it or closes, or 30 seconds pass.
import { randomUUID } from 'node:crypto'
import type * as Y from 'yjs'
import { holdsOf } from '../../co-editing/held'
import type { HoldReason } from '../../co-editing/held'

export const HOLD_MS = 30_000

export function createBusyHold<Window extends object>(doc: Y.Doc, origin: unknown, now = () => Date.now()) {
  const holds = holdsOf(doc)
  const taken = new Map<Window, string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function expire() {
    const at = now()
    const ended = [...holds.entries()].filter(([, { until }]) => until <= at).map(([key]) => key)
    ended.length && doc.transact(() => ended.forEach(key => holds.delete(key)), origin)
  }

  function schedule() {
    clearTimeout(timer)
    timer = undefined
    const next = Math.min(...[...holds.values()].map(({ until }) => until))
    if (Number.isFinite(next)) {
      timer = setTimeout(() => {
        expire()
        schedule()
      }, Math.max(0, next - now()))
      timer.unref?.()
    }
  }

  holds.observe(schedule)
  expire()
  schedule()

  return {
    take(window: Window, reason: HoldReason) {
      const key = taken.get(window) ?? randomUUID()
      taken.set(window, key)
      doc.transact(() => holds.set(key, { reason, until: now() + HOLD_MS }), origin)
    },
    release(window: Window) {
      const key = taken.get(window)
      taken.delete(window)
      key && holds.has(key) && doc.transact(() => holds.delete(key), origin)
    },
    held: () => holds.size > 0,
    stop() {
      clearTimeout(timer)
      holds.unobserve(schedule)
    },
  }
}
