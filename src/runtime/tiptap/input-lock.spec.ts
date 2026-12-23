import { afterEach, describe, expect, test } from 'vitest'
import { Editor, Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import { inputLock, showLock } from './input-lock'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.destroy()))

function lockedEditor() {
  const lock = { on: true }
  const pasted: string[] = []
  const another = Extension.create({ name: 'another', addProseMirrorPlugins: () => [new Plugin({ props: { handlePaste: (_, __, slice) => (pasted.push(slice.content.textBetween(0, slice.content.size)), false) } })] })
  const editor = new Editor({ element: document.body.appendChild(document.createElement('div')), extensions: [StarterKit, another, inputLock(() => lock.on)], content: '<p>Hello</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(6)
  return { editor, lock, pasted }
}

describe('the input lock', () => {
  test('refuses pasted text and HTML while locked, and takes them once unlocked', () => {
    const { editor, lock } = lockedEditor()
    const refused = [editor.view.pasteText(' text'), editor.view.pasteHTML('<p><strong>html</strong></p>'), editor.getHTML()]
    lock.on = false

    editor.view.pasteText(' text')

    expect([refused, editor.getHTML()]).toEqual([[true, true, '<p>Hello</p>'], '<p>Hello text</p>'])
  })

  test('keeps a paste made while locked from every other extension, and passes it on once unlocked', () => {
    const { editor, lock, pasted } = lockedEditor()
    editor.view.pasteText('locked')
    lock.on = false

    editor.view.pasteText('open')

    expect(pasted).toEqual(['open'])
  })

  test('prevents the browser\'s own input while locked, and leaves it alone once unlocked', () => {
    const { editor, lock } = lockedEditor()
    const input = () => {
      const event = new InputEvent('beforeinput', { inputType: 'insertText', data: '!', bubbles: true, cancelable: true })
      editor.view.dom.dispatchEvent(event)
      return event.defaultPrevented
    }
    const whileLocked = input()
    lock.on = false

    expect([whileLocked, input()]).toEqual([true, false])
  })

  test('refuses a change made in this window while locked, and takes it once unlocked', () => {
    const { editor, lock } = lockedEditor()
    editor.commands.insertContent('!')
    const whileLocked = editor.getHTML()
    lock.on = false

    editor.commands.insertContent('!')

    expect([whileLocked, editor.getHTML()]).toEqual(['<p>Hello</p>', '<p>Hello!</p>'])
  })

  test('shows the lock as read-only, puts it back if something takes it away, and drops it once unlocked', async () => {
    const { editor, lock } = lockedEditor()
    showLock(editor)
    const shown = editor.view.dom.getAttribute('aria-readonly')
    editor.view.dom.removeAttribute('aria-readonly')
    await new Promise(resolve => setTimeout(resolve))
    const putBack = editor.view.dom.getAttribute('aria-readonly')
    lock.on = false

    showLock(editor)

    expect([shown, putBack, editor.view.dom.hasAttribute('aria-readonly')]).toEqual(['true', 'true', false])
  })
})
