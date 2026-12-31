// Holds an editor's caret so that text put in at it while held goes before it, unless the caret moves meanwhile.
import type { Editor } from '@tiptap/core'
import { anchorsIn, anchorsPast, positionsIn } from './anchors'

export type CaretPast = (editor: Editor | undefined) => void

export function holdCaretPast(held: Editor | undefined): CaretPast {
  if (!held?.isInitialized) {
    return () => {}
  }
  const { anchor, head } = held.state.selection
  const before = anchorsIn(held.state, anchor, head)
  const past = before && anchorsPast(held.state, before)
  return (editor) => {
    if (!before || !past || !editor || editor.isDestroyed) {
      return
    }
    const [from, to] = positionsIn(editor.state, before)
    const [pastFrom, pastTo] = positionsIn(editor.state, past)
    const unmoved = from === editor.state.selection.anchor && to === editor.state.selection.head
    unmoved && pastFrom !== null && pastTo !== null && editor.commands.setTextSelection({ from: pastFrom, to: pastTo })
  }
}
