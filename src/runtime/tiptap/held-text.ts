// Reads a copy of a shared text as it would be with the keys held during a lock typed at this window's caret.
import { Editor, getSchema } from '@tiptap/core'
import type { Extensions } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { Node } from '@tiptap/pm/model'
import { absolutePositionToRelativePosition, initProseMirrorDoc, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import { parseOptions } from './extensions'
import { pressAll } from './held-keys'

const FRAGMENT = 'default'

export type HeldCaret
  = | { anchor: Y.RelativePosition, head: Y.RelativePosition }
    | { from: number, to: number }

export function textOfNode(node: Node) {
  return node.textBetween(0, node.content.size, '\n\n')
}

export function caretOf(editor: Pick<Editor, 'state'>): HeldCaret {
  const { anchor, head } = editor.state.selection
  const binding = ySyncPluginKey.getState(editor.state)?.binding
  return binding
    ? { anchor: absolutePositionToRelativePosition(anchor, binding.type, binding.mapping), head: absolutePositionToRelativePosition(head, binding.type, binding.mapping) }
    : { from: anchor, to: head }
}

export function heldText(copy: Y.Doc, caret: HeldCaret | undefined, keys: readonly KeyboardEvent[], extensions: Extensions) {
  const fragment = copy.getXmlFragment(FRAGMENT)
  const { doc, mapping } = initProseMirrorDoc(fragment, getSchema(extensions))
  if (!keys.length) {
    return textOfNode(doc)
  }
  const at = (relative: Y.RelativePosition) => relativePositionToAbsolutePosition(copy, fragment, relative, mapping)
  const [anchor, head] = !caret ? [] : 'anchor' in caret ? [at(caret.anchor), at(caret.head)] : [caret.from, caret.to]
  const scratch = new Editor({ element: document.createElement('div'), extensions, content: doc.toJSON(), parseOptions })
  try {
    const size = scratch.state.doc.content.size
    const clamp = (pos: number | null | undefined) => Math.min(Math.max(pos ?? size, 0), size)
    scratch.view.dispatch(scratch.state.tr.setSelection(TextSelection.create(scratch.state.doc, clamp(anchor), clamp(head ?? anchor))))
    pressAll(scratch.view, keys)
    return textOfNode(scratch.state.doc)
  }
  finally {
    scratch.destroy()
  }
}
