// Has ProseMirror read a caret move the browser has made but not yet reported before each message from the room is applied, so another person's change never puts the caret back.
import type { Editor } from '@tiptap/core'
import type { Join } from '../co-editing/contracts'
import { caretIn } from './focus-keep'

export type Messages = Pick<Join['provider'], 'on' | 'off'>

function unread(editor: Editor) {
  const caret = !editor.isDestroyed && editor.view.hasFocus() ? caretIn(editor) : undefined
  const { anchor, head } = editor.state.selection
  return !!caret && (caret.from !== anchor || caret.to !== head)
}

export function readCaretBeforeMessages(messages: Messages, editor: Editor) {
  const read = () => {
    try {
      unread(editor) && editor.view.dom.ownerDocument.dispatchEvent(new Event('selectionchange'))
    }
    catch {
      return
    }
  }
  messages.on('message', read)
  return () => messages.off('message', read)
}
