// Keeps the caret after the same characters when the editor rebuilds, and never takes focus from another field.
import type { Editor } from '@tiptap/core'
import { anchorsIn, positionsIn } from './anchors'
import type { Anchors } from './anchors'

export type Caret = { from: number, to: number, anchors?: Anchors } | undefined

export function caretIn(previous: Editor | undefined): Caret {
  const selection = document.getSelection()
  if (!previous || !selection?.anchorNode || !selection.focusNode || !previous.view.dom.contains(selection.anchorNode) || !previous.view.dom.contains(selection.focusNode)) {
    return
  }
  try {
    return { from: previous.view.posAtDOM(selection.anchorNode, selection.anchorOffset), to: previous.view.posAtDOM(selection.focusNode, selection.focusOffset) }
  }
  catch {
    return
  }
}

export function caretKept(previous: Editor | undefined, focus: boolean): Caret {
  const at = (focus ? caretIn(previous) : undefined) ?? (previous && { from: previous.state.selection.from, to: previous.state.selection.to })
  return at && { ...at, anchors: anchorsIn(previous!.state, at.from, at.to) }
}

export function caretOn(editor: Editor, caret: Caret): Caret {
  const [from, to] = caret?.anchors ? positionsIn(editor.state, caret.anchors) : [null, null]
  return from === null || to === null ? caret : { from, to }
}

export function focusTaken(dom: HTMLElement | undefined) {
  const active = document.activeElement
  return !!active && active !== document.body && !(dom && active.contains(dom))
}

export function besideClicked(dom: HTMLElement | undefined) {
  const clicked = document.getSelection()?.anchorNode?.parentElement?.closest('.ProseMirror')
  return !!clicked && clicked !== dom && document.activeElement !== document.body && !!document.activeElement?.contains(clicked)
}
