// Keeps the keys pressed before the editor can take them, after any it is given, then types them into it, holding on through caret moves, saying when it holds one, and can keep the moves and Escape from a page control holding the focus meanwhile.
import type { EditorView } from '@tiptap/pm/view'

const LIMIT_MS = 5000
const MODIFIERS = ['Shift', 'CapsLock', 'Alt', 'AltGraph', 'Control', 'Meta']
const MOVES = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']
const DELETES = ['Backspace', 'Delete']

function types({ key, ctrlKey, metaKey, altKey, isComposing }: KeyboardEvent) {
  if (metaKey || isComposing) {
    return false
  }
  if (altKey) {
    return key.length === 1 && !/[a-z\d ]/i.test(key)
  }
  return !ctrlKey && (key.length === 1 || key === 'Enter' || DELETES.includes(key))
}

function typeText(view: EditorView, text: string) {
  const { from, to } = view.state.selection
  const insert = () => view.state.tr.insertText(text, from, to)
  view.someProp('handleTextInput', handle => handle(view, from, to, text, insert)) || view.dispatch(insert())
}

function deleteBefore(view: EditorView) {
  const { $from } = view.state.selection
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc')
  const last = [...new Intl.Segmenter().segment(before)].at(-1)
  last && view.dispatch(view.state.tr.delete($from.pos - last.segment.length, $from.pos))
}

function deleteAfter(view: EditorView) {
  const { $from } = view.state.selection
  const after = $from.parent.textBetween($from.parentOffset, $from.parent.content.size, undefined, '\ufffc')
  const next = [...new Intl.Segmenter().segment(after)][0]
  next && view.dispatch(view.state.tr.delete($from.pos, $from.pos + next.segment.length))
}

function press(view: EditorView, event: KeyboardEvent) {
  if (view.someProp('handleKeyDown', handle => handle(view, event))) {
    return
  }
  event.key === 'Backspace' ? deleteBefore(view) : event.key === 'Delete' ? deleteAfter(view) : typeText(view, event.key)
}

export function pressAll(view: EditorView, events: readonly KeyboardEvent[]) {
  events.forEach(event => press(view, event))
}

export type HeldKeys = ReturnType<typeof holdKeys>

export function holdKeys(wanted: () => boolean, { limitMs = LIMIT_MS as number | null, throughShortcuts = false, after = [] as readonly KeyboardEvent[], shields = (() => false) as () => boolean, onHeld = () => {} } = {}) {
  const held = [...after]

  function hold(event: KeyboardEvent) {
    if (MODIFIERS.includes(event.key) || !wanted()) {
      return
    }
    if (!types(event)) {
      const move = MOVES.includes(event.key) && !event.ctrlKey && !event.metaKey
      ;(held.length && move) || (shields() && (move || event.key === 'Escape')) ? event.preventDefault() : throughShortcuts || move || stop()
      return
    }
    event.preventDefault()
    if (!event.repeat) {
      held.push(event)
      onHeld()
    }
  }

  function stop() {
    clearTimeout(limit)
    window.removeEventListener('keydown', hold, true)
  }

  const limit = limitMs === null ? undefined : setTimeout(stop, limitMs)
  window.addEventListener('keydown', hold, true)

  return {
    stop,
    held: () => [...held] as readonly KeyboardEvent[],
    typeInto(view: EditorView) {
      stop()
      pressAll(view, held.splice(0))
    },
  }
}
