// Keeps a text left with typing unsaved loaded for ten minutes after its last window goes, holding no cookie, so a typist who comes back can save it.
const HOLD_MS = 10 * 60_000

type After = (ms: number, run: () => void) => () => void

const afterTimeout: After = (ms, run) => {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export function createHolding<Text extends object>({ idle, unload, after = afterTimeout }: { idle: (text: Text) => boolean, unload: (text: Text) => void, after?: After }) {
  const timers = new WeakMap<Text, () => void>()
  const over = new WeakSet<Text>()

  return {
    holds(text: Text) {
      if (over.delete(text)) {
        return false
      }
      timers.get(text)?.()
      timers.set(text, after(HOLD_MS, () => {
        timers.delete(text)
        if (idle(text)) {
          over.add(text)
          unload(text)
        }
      }))
      return true
    },
    forget(text: Text) {
      timers.get(text)?.()
      timers.delete(text)
      over.delete(text)
    },
  }
}
