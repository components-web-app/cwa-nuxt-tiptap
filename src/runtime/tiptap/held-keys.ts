// Keeps the keys pressed before the editor can take them, then types them into it.
import type { EditorView } from '@tiptap/pm/view'

function types({ key, ctrlKey, metaKey, altKey, isComposing }: KeyboardEvent) {
  return !ctrlKey && !metaKey && !altKey && !isComposing && (key.length === 1 || key === 'Enter' || key === 'Backspace')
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

export function holdKeys(wanted: () => boolean) {
  const held: KeyboardEvent[] = []

  function hold(event: KeyboardEvent) {
    if (!types(event) || !wanted()) {
      return
    }
    event.preventDefault()
    event.repeat || held.push(event)
  }

  function stop() {
    window.removeEventListener('keydown', hold, true)
  }

  window.addEventListener('keydown', hold, true)

  return {
    stop,
    typeInto(view: EditorView) {
      held.splice(0).forEach(event => press(view, event))
    },
  }
}
