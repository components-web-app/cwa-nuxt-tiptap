// Focuses the editor with the caret after its last block, also when that block holds no text.
import type { Editor } from '@tiptap/core'
import { GapCursor } from '@tiptap/pm/gapcursor'

export function focusEnd(editor: Editor) {
  editor.chain().focus('end').command(({ tr }) => {
    tr.doc.lastChild?.isLeaf && tr.setSelection(new GapCursor(tr.doc.resolve(tr.doc.content.size)))
    return true
  }).run()
}
