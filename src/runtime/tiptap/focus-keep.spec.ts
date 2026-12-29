import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from '@tiptap/core'
import { parseOptions, textExtensions } from './extensions'
import { besideClicked, caretIn, focusTaken } from './focus-keep'

const editors: Editor[] = []
const fields: HTMLElement[] = []

function editorIn() {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({ element, content: '<p>Hello there</p>', parseOptions, extensions: textExtensions(false) })
  editors.push(editor)
  return editor
}

function field() {
  const input = document.createElement('input')
  document.body.append(input)
  fields.push(input)
  return input
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy())
  fields.splice(0).forEach(element => element.remove())
  document.body.innerHTML = ''
})

describe('keeping the caret when the editor rebuilds', () => {
  test('the caret placed in the old editor is placed again in the new one', () => {
    const old = editorIn()
    old.commands.setTextSelection({ from: 3, to: 6 })
    old.view.focus()

    const caret = caretIn(old)
    const rebuilt = editorIn()
    rebuilt.commands.setTextSelection(caret!)

    expect([caret, rebuilt.state.selection.from, rebuilt.state.selection.to]).toEqual([{ from: 3, to: 6 }, 3, 6])
  })

  test('no caret is kept when the selection is not in the old editor', () => {
    const old = editorIn()
    const other = editorIn()
    other.commands.setTextSelection(2)
    other.view.focus()

    expect([caretIn(old), caretIn(undefined)]).toEqual([undefined, undefined])
  })

  test('no caret is kept when the selection only starts in the old editor', () => {
    const old = editorIn()
    const outside = field()
    const words = old.view.dom.querySelector('p')!.firstChild!
    document.getSelection()!.setBaseAndExtent(words, 1, outside, 0)

    expect(caretIn(old)).toBeUndefined()
  })
})

describe('never taking focus from another field', () => {
  test('focus is taken when another field has it, and not when nothing or this editor has it', () => {
    const editor = editorIn()
    const taken = [focusTaken(undefined), focusTaken(editor.view.dom)]
    editor.view.focus()
    taken.push(focusTaken(editor.view.dom))
    field().focus()
    taken.push(focusTaken(editor.view.dom))

    expect(taken).toEqual([false, false, false, true])
  })

  test('a click in another editor counts as beside this one while that editor has focus, and a click in this one does not', () => {
    const editor = editorIn()
    const other = editorIn()
    const beside = [besideClicked(editor.view.dom)]
    other.commands.setTextSelection(2)
    other.view.focus()
    beside.push(besideClicked(editor.view.dom), besideClicked(other.view.dom))
    other.view.dom.blur()
    beside.push(besideClicked(editor.view.dom))
    other.view.focus()
    field().focus()
    beside.push(besideClicked(editor.view.dom))

    expect(beside).toEqual([false, true, false, false, false])
  })
})
