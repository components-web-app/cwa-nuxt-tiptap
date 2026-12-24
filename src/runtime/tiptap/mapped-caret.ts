// Carries the caret from an editor on one room's document to the editor on the next room's, through the Yjs items both documents hold.
import type { Editor } from '@tiptap/core'
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap'
import type { Caret } from './focus-keep'

type Relative = ReturnType<typeof absolutePositionToRelativePosition>
export type RelativeCaret = { from: Relative, to: Relative } | undefined

function bindingOf(editor: Editor) {
  const state = ySyncPluginKey.getState(editor.state) as { doc: Parameters<typeof relativePositionToAbsolutePosition>[0], type: Parameters<typeof relativePositionToAbsolutePosition>[1], binding?: { mapping: Parameters<typeof relativePositionToAbsolutePosition>[3] } } | undefined
  return state?.binding ? { doc: state.doc, type: state.type, mapping: state.binding.mapping } : undefined
}

export function relativeCaret(editor: Editor | undefined, caret: Caret): RelativeCaret {
  const bound = editor && !editor.isDestroyed && caret ? bindingOf(editor) : undefined
  return bound && caret ? { from: absolutePositionToRelativePosition(caret.from, bound.type, bound.mapping), to: absolutePositionToRelativePosition(caret.to, bound.type, bound.mapping) } : undefined
}

export function absoluteCaret(editor: Editor, caret: RelativeCaret): Caret {
  const bound = caret ? bindingOf(editor) : undefined
  if (!bound || !caret) {
    return undefined
  }
  const from = relativePositionToAbsolutePosition(bound.doc, bound.type, caret.from, bound.mapping)
  const to = relativePositionToAbsolutePosition(bound.doc, bound.type, caret.to, bound.mapping)
  return from === null || to === null ? undefined : { from, to }
}
