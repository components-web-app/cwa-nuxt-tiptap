import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from '@tiptap/core'
import { Collaboration } from '@tiptap/extension-collaboration'
import * as Y from 'yjs'
import { copyOf } from '../co-editing/copy'
import { parseOptions, textExtensions } from './extensions'
import { caretOf, heldWords } from './held-text'

const editors: Editor[] = []

function editorOn(doc: Y.Doc) {
  const editor = new Editor({ element: document.createElement('div'), parseOptions, extensions: [...textExtensions(true), Collaboration.configure({ document: doc })] })
  editors.push(editor)
  return editor
}

function typeAt(editor: Editor, at: number, words: string) {
  ;[...words].forEach((key, index) => editor.view.dispatch(editor.state.tr.insertText(key, at + index)))
}

const keysOf = (words: string) => [...words].map(key => new KeyboardEvent('keydown', { key }))
const textOf = (doc: Y.Doc) => editorOn(doc).state.doc.textContent

afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy())
})

describe('keys held at a caret', () => {
  test('typed onto a copy holding a word someone typed at that caret since, starting with the letter after it, go in before that word, never inside it', () => {
    const doc = new Y.Doc({ gc: false })
    const held = editorOn(doc)
    held.commands.setContent('<p>to be eaten</p>')
    held.commands.setTextSelection(5)
    const caret = caretOf(held)
    const theirs = copyOf(doc)
    typeAt(editorOn(theirs), 5, ' deuekx0')

    const { words } = heldWords(copyOf(theirs), caret, keysOf('5x'), textExtensions(false))

    expect([textOf(theirs), textOf(words)]).toEqual(['to b deuekx0e eaten', 'to b5x deuekx0e eaten'])
  })
})
