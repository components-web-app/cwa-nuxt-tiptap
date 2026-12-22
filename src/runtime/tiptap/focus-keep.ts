// Keeps the caret where it was when the editor rebuilds, and never takes focus from another field.
import type { Editor } from '@tiptap/core'

export type Caret = { from: number, to: number } | undefined

export function caretIn(previous: Editor | undefined): Caret {
  const selection = document.getSelection()
  if (!previous || !selection?.anchorNode || !selection.focusNode || !previous.view.dom.contains(selection.anchorNode)) {
    return
  }
  try {
    return { from: previous.view.posAtDOM(selection.anchorNode, selection.anchorOffset), to: previous.view.posAtDOM(selection.focusNode, selection.focusOffset) }
  }
  catch {
    return
  }
}

export function focusTaken(dom: HTMLElement | undefined) {
  const active = document.activeElement
  return !!active && active !== document.body && !(dom && active.contains(dom))
}

export function besideClicked(dom: HTMLElement | undefined) {
  const clicked = document.getSelection()?.anchorNode?.parentElement?.closest('.ProseMirror')
  return !!clicked && clicked !== dom && document.activeElement !== document.body && !!document.activeElement?.contains(clicked)
}
