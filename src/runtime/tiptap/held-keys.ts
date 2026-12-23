// Keeps the keys pressed before the editor can take them, then types them into it.
import type { EditorView } from '@tiptap/pm/view'

const LIMIT_MS = 5000
const MODIFIERS = ['Shift', 'CapsLock', 'Alt', 'AltGraph', 'Control', 'Meta']

function types({ key, ctrlKey, metaKey, altKey, isComposing }: KeyboardEvent) {
  if (metaKey || isComposing) {
    return false
  }
  if (altKey) {
    return key.length === 1 && !/[a-z\d ]/i.test(key)
  }
  return !ctrlKey && (key.length === 1 || key === 'Enter' || key === 'Backspace')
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

function press(view: EditorView, event: KeyboardEvent) {
  if (view.someProp('handleKeyDown', handle => handle(view, event))) {
    return
  }
  event.key === 'Backspace' ? deleteBefore(view) : typeText(view, event.key)
}

export function holdKeys(wanted: () => boolean, { limitMs = LIMIT_MS as number | undefined, throughShortcuts = false } = {}) {
  const held: KeyboardEvent[] = []

  function hold(event: KeyboardEvent) {
    if (MODIFIERS.includes(event.key) || !wanted()) {
      return
    }
    if (!types(event)) {
      throughShortcuts || stop()
      return
    }
    event.preventDefault()
    event.repeat || held.push(event)
  }

  function stop() {
    clearTimeout(limit)
    window.removeEventListener('keydown', hold, true)
  }

  const limit = limitMs === undefined ? undefined : setTimeout(stop, limitMs)
  window.addEventListener('keydown', hold, true)

  return {
    stop,
    typeInto(view: EditorView) {
      stop()
      held.splice(0).forEach(event => press(view, event))
    },
  }
}
