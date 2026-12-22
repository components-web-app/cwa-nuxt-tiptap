// Keeps a text left with typing unsaved loaded for ten minutes after its last window goes, holding no cookie, so a typist who comes back can save it.
const HOLD_MS = 10 * 60_000

export function createHolding<Text extends object>({ idle, unload }: { idle: (text: Text) => boolean, unload: (text: Text) => void }) {
  const timers = new WeakMap<Text, ReturnType<typeof setTimeout>>()
  const over = new WeakSet<Text>()

  return {
    holds(text: Text) {
      if (over.delete(text)) {
        return false
      }
      clearTimeout(timers.get(text))
      const timer = setTimeout(() => {
        timers.delete(text)
        if (idle(text)) {
          over.add(text)
          unload(text)
        }
      }, HOLD_MS)
      timer.unref?.()
      timers.set(text, timer)
      return true
    },
    forget(text: Text) {
      clearTimeout(timers.get(text))
      timers.delete(text)
      over.delete(text)
    },
  }
}
