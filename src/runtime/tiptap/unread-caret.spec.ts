import { afterEach, expect, test } from 'vitest'
import { Editor } from '@tiptap/core'
import { parseOptions, textExtensions } from './extensions'
import { readCaretBeforeMessages } from './unread-caret'

const editors: Editor[] = []
let unreported = false
const swallow = (event: Event) => unreported && event.stopImmediatePropagation()
window.addEventListener('selectionchange', swallow, true)

function room() {
  const listeners = new Set<() => void>()
  return {
    on: (_: 'message', listener: () => void) => listeners.add(listener),
    off: (_: 'message', listener: () => void) => listeners.delete(listener),
    message: () => listeners.forEach(listener => listener()),
    listening: () => listeners.size,
  }
}

function focused() {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({ element, content: '<p>First</p><p>Second line</p>', parseOptions, extensions: textExtensions(false) })
  editors.push(editor)
  editor.commands.setTextSelection(3)
  editor.view.focus()
  return editor
}

function browserMovesCaret(editor: Editor, offset: number) {
  unreported = true
  const words = editor.view.dom.querySelectorAll('p')[1]!.firstChild!
  document.getSelection()!.collapse(words, offset)
}

function messageArrives(messages: ReturnType<typeof room>) {
  unreported = false
  messages.message()
}

afterEach(() => {
  unreported = false
  editors.splice(0).forEach(editor => editor.destroy())
  document.body.innerHTML = ''
})

test('a caret the browser moved but has not reported yet is read before a message from the room is applied, so the change cannot put the caret back', () => {
  const editor = focused()
  const messages = room()
  readCaretBeforeMessages(messages, editor)
  browserMovesCaret(editor, 11)
  const before = editor.state.selection.head

  messageArrives(messages)

  expect([before, editor.state.selection.head]).toEqual([3, 19])
})

test('a selection the browser extended from the caret but has not reported yet is read before a message from the room is applied', () => {
  const editor = focused()
  const messages = room()
  readCaretBeforeMessages(messages, editor)
  unreported = true
  const words = editor.view.dom.querySelectorAll('p')[0]!.firstChild!
  document.getSelection()!.setBaseAndExtent(words, 2, words, 5)

  messageArrives(messages)

  expect([editor.state.selection.anchor, editor.state.selection.head]).toEqual([3, 6])
})

test('a message changes nothing when ProseMirror already holds the browser\'s caret', () => {
  const editor = focused()
  const messages = room()
  readCaretBeforeMessages(messages, editor)
  let reads = 0
  const count = () => reads++
  document.addEventListener('selectionchange', count)

  messageArrives(messages)
  document.removeEventListener('selectionchange', count)

  expect([reads, editor.state.selection.head]).toEqual([0, 3])
})

test('a caret moved in another field is not read into the editor', () => {
  const editor = focused()
  const messages = room()
  readCaretBeforeMessages(messages, editor)
  const input = document.createElement('div')
  input.textContent = 'elsewhere'
  document.body.append(input)
  unreported = true
  document.getSelection()!.collapse(input.firstChild!, 4)

  messageArrives(messages)

  expect(editor.state.selection.head).toBe(3)
})

test('once stopped, messages no longer read the caret', () => {
  const editor = focused()
  const messages = room()
  const stop = readCaretBeforeMessages(messages, editor)
  stop()
  browserMovesCaret(editor, 11)

  messageArrives(messages)

  expect([messages.listening(), editor.state.selection.head]).toEqual([0, 3])
})

test('a message from the room still reaches the text when reading the caret fails', () => {
  const editor = focused()
  const messages = room()
  readCaretBeforeMessages(messages, editor)
  editor.view.hasFocus = () => {
    throw new Error('The editor view is not available')
  }

  expect(() => messageArrives(messages)).not.toThrow()
})
