// Holds a shared text read-only for every window while one window's Publish, Delete or Add runs, until that window releases it or closes, or 30 seconds pass, and once flushed keeps it from being saved until then.
import { randomUUID } from 'node:crypto'
import type * as Y from 'yjs'
import { holdsOf } from '../../co-editing/held'
import type { HoldReason } from '../../co-editing/held'

export const HOLD_MS = 30_000

export function createBusyHold<Window extends object>(doc: Y.Doc, origin: unknown, { now = () => Date.now(), free = () => {} }: { now?: () => number, free?: () => void } = {}) {
  const holds = holdsOf(doc)
  const taken = new Map<Window, string>()
  const asked = new Map<Window, HoldReason | false>()
  const closed = new WeakSet<Window>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const saves = () => ![...holds.values()].some(hold => hold.flushed)
  let saving = saves()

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

  function freeOnceSaving() {
    const was = saving
    saving = saves()
    !was && saving && free()
  }

  holds.observe(schedule)
  holds.observe(freeOnceSaving)
  expire()
  schedule()

  function release(window: Window) {
    const key = taken.get(window)
    taken.delete(window)
    key && holds.has(key) && doc.transact(() => holds.delete(key), origin)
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
      doc.transact(() => holds.set(key, { reason, until: now() + HOLD_MS }), origin)
    },
    close(window: Window) {
      closed.add(window)
      asked.delete(window)
      release(window)
    },
    flushed() {
      doc.transact(() => holds.forEach((hold, key) => holds.set(key, { ...hold, flushed: true })), origin)
    },
    held: () => holds.size > 0,
    saves,
    stop() {
      clearTimeout(timer)
      holds.unobserve(schedule)
      holds.unobserve(freeOnceSaving)
    },
  }
}
