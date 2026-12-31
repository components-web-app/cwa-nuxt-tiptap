// Anchors a caret on the characters of an editor's shared text, before or after text put in at it, and finds those characters again in another copy of the text.
import type { EditorState } from '@tiptap/pm/state'
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap'
import type { ProsemirrorMapping } from '@tiptap/y-tiptap'
import * as Y from 'yjs'

export interface Anchors { anchor: Y.RelativePosition, head: Y.RelativePosition }

export function anchorsIn(state: EditorState, anchor: number, head: number): Anchors | undefined {
  const binding = ySyncPluginKey.getState(state)?.binding
  try {
    return binding && { anchor: absolutePositionToRelativePosition(anchor, binding.type, binding.mapping), head: absolutePositionToRelativePosition(head, binding.type, binding.mapping) }
  }
  catch {
    return undefined
  }
}

function past(relative: Y.RelativePosition, doc: Y.Doc) {
  const at = Y.createAbsolutePositionFromRelativePosition(relative, doc)
  return at && Y.createRelativePositionFromTypeIndex(at.type, at.index, 0)
}

export function anchorsPast(state: EditorState, anchor: number, head: number): Anchors | undefined {
  const binding = ySyncPluginKey.getState(state)?.binding
  const before = anchorsIn(state, anchor, head)
  const [from, to] = binding && before ? [past(before.anchor, binding.doc), past(before.head, binding.doc)] : []
  return from && to ? { anchor: from, head: to } : undefined
}

export function positionsOf({ anchor, head }: Anchors, doc: Y.Doc, fragment: Y.XmlFragment, mapping: ProsemirrorMapping) {
  return [relativePositionToAbsolutePosition(doc, fragment, anchor, mapping), relativePositionToAbsolutePosition(doc, fragment, head, mapping)] as const
}

export function positionsIn(state: EditorState, anchors: Anchors) {
  const binding = ySyncPluginKey.getState(state)?.binding
  return binding ? positionsOf(anchors, binding.doc, binding.type, binding.mapping) : [null, null] as const
}
