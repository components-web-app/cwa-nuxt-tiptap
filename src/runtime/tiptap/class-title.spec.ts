import { afterEach, describe, expect, test } from 'vitest'
import { Editor, Node } from '@tiptap/core'
import type { Extensions } from '@tiptap/core'
import type { Slice } from '@tiptap/pm/model'
import { parseOptions, textExtensions } from './extensions'

let editor: Editor | undefined

const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'inline*',
  addAttributes: () => ({ class: { default: null }, title: { default: null } }),
  parseHTML: () => [{ tag: 'aside' }],
  renderHTML: ({ HTMLAttributes }) => ['aside', HTMLAttributes, 0],
})

function edited(content: string, site: Extensions = []) {
  editor = new Editor({ element: document.body.appendChild(document.createElement('div')), content, parseOptions, extensions: textExtensions(false, site) })
  return editor
}

afterEach(() => {
  editor?.destroy()
  editor = undefined
  document.body.innerHTML = ''
})

describe('the class and title the API stored on a text', () => {
  test('Enter starts a new block with neither, so the block it splits keeps its own', () => {
    const typing = edited('<h2 class="title" title="T">Heading</h2><p class="lead" title="P">Hello</p>')
    for (const [at, typed] of [[8, 'a'], [18, 'b']] as const) {
      typing.commands.setTextSelection(at)
      typing.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      typing.commands.insertContent(typed)
    }

    expect(editor!.getHTML()).toBe('<h2 class="title" title="T">Heading</h2><p>a</p><p class="lead" title="P">Hello</p><p>b</p>')
  })

  test('a paste brings neither in, on blocks, list items, marks or links', () => {
    edited('<p></p>').view.pasteHTML('<h2 class="a" title="b">H</h2><ul class="c"><li class="d" title="e"><p>i</p></li></ul><p class="f" title="g"><strong class="h" title="i">s</strong> <a class="j" title="k" href="/x">l</a></p>')

    expect(editor!.getHTML()).toBe('<h2>H</h2><ul><li><p>i</p></li></ul><p><strong>s</strong> <a href="/x">l</a></p>')
  })

  test('a paste keeps the class and title of a site\'s own node that holds them', () => {
    edited('<p></p>', [Callout]).view.pasteHTML('<p>a</p><aside class="warning" title="Careful">c</aside><p>d</p>')

    expect(editor!.getHTML()).toBe('<p>a</p><aside class="warning" title="Careful">c</aside><p>d</p>')
  })

  test('content dragged within the text keeps both, as it is only moved', () => {
    const { view, state } = edited('<p class="lead" title="P"><strong class="b">Hello</strong></p><p>x</p>')
    const slice = state.doc.slice(0, 9)
    view.dragging = { slice, move: true }
    let dropped: Slice | undefined
    view.someProp('transformPasted', (transform) => {
      dropped = transform(slice, view, false)
    })

    expect(dropped!.eq(slice)).toBe(true)
  })
})
