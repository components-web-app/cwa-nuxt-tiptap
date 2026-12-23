// Keeps what each person typed in a text since its last save: who a save may go out as, and what to take back out of the text if they are sent away or typed while it was locked, telling the windows it came from.
import * as Y from 'yjs'

type Origin = { source?: string, connection?: { context?: { key?: string } }, context?: { key?: string } } | null | undefined

function keyOf(origin: unknown) {
  const { source, connection, context } = (origin ?? {}) as NonNullable<Origin>
  return source === 'connection' ? connection?.context?.key : source === 'local' ? context?.key : undefined
}

function takeBack(text: Y.Doc, undo: Y.UndoManager) {
  text.transact(() => undo.undo(), { source: 'local' })
}

export function createTyping<Text extends Y.Doc>() {
  const texts = new Map<Text, Map<string, { undo: Y.UndoManager, at: number }>>()
  let clock = 0

  return {
    watch(text: Text, locked: () => boolean = () => false, windowsOf: (origin: unknown) => number[] = () => [], told: (windows: number[]) => void = () => {}) {
      const people = new Map<string, { undo: Y.UndoManager, at: number }>()
      texts.set(text, people)
      text.on('beforeTransaction', (transaction: Y.Transaction) => {
        const key = keyOf(transaction.origin)
        if (!key || people.has(key) || texts.get(text) !== people) {
          return
        }
        const undo = new Y.UndoManager(text, { captureTimeout: 0, trackedOrigins: new Set([Object]), captureTransaction: ({ origin, changed }) => keyOf(origin) === key && changed.size > 0 })
        const typed = { undo, at: 0 }
        undo.on('stack-item-added', ({ type, origin }) => {
          if (type !== 'undo') {
            return
          }
          if ((origin as NonNullable<Origin>)?.source === 'connection' && locked()) {
            takeBack(text, undo)
            undo.clear(false, true)
            told(windowsOf(origin))
            return
          }
          typed.at = ++clock
        })
        people.set(key, typed)
      })
    },
    typed(text: Text) {
      return [...texts.get(text)?.entries() ?? []].filter(([, { undo }]) => undo.undoStack.length).sort(([, a], [, b]) => b.at - a.at).map(([key]) => key)
    },
    saving(text: Text) {
      const marks = [...texts.get(text)?.values() ?? []].map(typed => [typed, typed.undo.undoStack.length] as const)
      return () => marks.forEach(([{ undo }, length]) => undo.undoStack.splice(0, length))
    },
    drop(key: string, text: Text) {
      const typed = texts.get(text)?.get(key)
      while (typed?.undo.undoStack.length) {
        takeBack(text, typed.undo)
      }
      typed?.undo.destroy()
      texts.get(text)?.delete(key)
    },
    forget(text: Text) {
      texts.get(text)?.forEach(({ undo }) => undo.destroy())
      texts.delete(text)
    },
    size: () => texts.size,
  }
}
