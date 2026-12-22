// Holds a text's save that had nobody to go out as and something unsaved, and sends it as the next person to join, or lets it go after ten minutes.
export const HOLD_MS = 600_000

export function createWaitingSaves<Text, Who>({ save, drop, unsaved }: { save: (text: Text, who: Who) => void, drop: (text: Text) => void, unsaved: (text: Text) => boolean }) {
  const waiting = new Map<Text, ReturnType<typeof setTimeout>>()

  function forget(text: Text) {
    clearTimeout(waiting.get(text))
    waiting.delete(text)
  }

  return {
    wait(text: Text) {
      if (!unsaved(text)) {
        forget(text)
        return false
      }
      if (waiting.has(text)) {
        return true
      }
      const timer = setTimeout(() => {
        waiting.delete(text)
        drop(text)
      }, HOLD_MS)
      timer.unref?.()
      waiting.set(text, timer)
      return true
    },
    joined(text: Text, who: Who) {
      if (waiting.has(text)) {
        forget(text)
        save(text, who)
      }
    },
    forget,
    size: () => waiting.size,
  }
}
