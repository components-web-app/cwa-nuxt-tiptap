// Gives a copy of a shared text as it would be with the keys held during a lock typed at this window's caret, and whether they changed it, and a shared text's words without their history.
import { Editor, getSchema } from '@tiptap/core'
import type { Extensions } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { Node } from '@tiptap/pm/model'
import { initProseMirrorDoc, prosemirrorToYDoc } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import { anchorsIn, positionsOf } from './anchors'
import type { Anchors } from './anchors'
import { parseOptions } from './extensions'
import { pressAll } from './held-keys'

const FRAGMENT = 'default'

export type HeldCaret = Anchors | { from: number, to: number }

export function textOfNode(node: Node) {
  return node.textBetween(0, node.content.size, '\n\n')
}

export function caretOf(editor: Pick<Editor, 'state'>): HeldCaret {
  const { anchor, head } = editor.state.selection
  return anchorsIn(editor.state, anchor, head) ?? { from: anchor, to: head }
}

export function bareWords(copy: Y.Doc, extensions: Extensions) {
  return prosemirrorToYDoc(initProseMirrorDoc(copy.getXmlFragment(FRAGMENT), getSchema(extensions)).doc, FRAGMENT)
}

export function heldWords(copy: Y.Doc, caret: HeldCaret | undefined, keys: readonly KeyboardEvent[], extensions: Extensions) {
  if (!keys.length) {
    return { words: copy, typed: false }
  }
  const fragment = copy.getXmlFragment(FRAGMENT)
  const { doc, mapping } = initProseMirrorDoc(fragment, getSchema(extensions))
  const [anchor, head] = !caret ? [] : 'anchor' in caret ? positionsOf(caret, copy, fragment, mapping) : [caret.from, caret.to]
  const scratch = new Editor({ element: document.createElement('div'), extensions, content: doc.toJSON(), parseOptions })
  try {
    const size = scratch.state.doc.content.size
    const clamp = (pos: number | null | undefined) => Math.min(Math.max(pos ?? size, 0), size)
    scratch.view.dispatch(scratch.state.tr.setSelection(TextSelection.create(scratch.state.doc, clamp(anchor), clamp(head ?? anchor))))
    const before = scratch.state.doc
    pressAll(scratch.view, keys)
    return { words: prosemirrorToYDoc(scratch.state.doc, FRAGMENT), typed: !before.eq(scratch.state.doc) }
  }
  finally {
    scratch.destroy()
  }
}
