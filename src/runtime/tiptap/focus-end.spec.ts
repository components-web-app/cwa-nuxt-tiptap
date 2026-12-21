// @vitest-environment happy-dom
import { afterEach, expect, test } from 'vitest'
import { Editor } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { focusEnd } from './focus-end'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

test.each([
  ['a paragraph', '<p>Hello</p>', '<p>Hello!</p>'],
  ['a list', '<ul><li><p>Hello</p></li></ul>', '<ul><li><p>Hello!</p></li></ul>'],
  ['a line', '<p>Hello</p><hr>', '<p>Hello</p><hr><p>!</p>'],
  ['nothing but a line', '<hr>', '<hr><p>!</p>'],
])('what is typed goes after the end of text that ends in %s', (_, content, after) => {
  editor = new Editor({ element: document.createElement('div'), content, extensions: [StarterKit.configure({ trailingNode: false })] })

  focusEnd(editor)
  expect(editor.getHTML()).toBe(content)
  editor.view.dispatch(editor.state.tr.insertText('!'))

  expect(editor.getHTML()).toBe(after)
})
