// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { LinkWithRel } from './link-rel'

let editor: Editor | undefined

function edited(content: string) {
  editor = new Editor({ element: document.createElement('div'), content, extensions: [StarterKit.configure({ link: false }), LinkWithRel.configure({ HTMLAttributes: { target: null } })] })
  return editor
}

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

describe('a link holds the rel the API stores, so a save never comes back different from what is in the editor', () => {
  test.each([
    ['a plain link gets none', '', null],
    ['any other rel stays', 'rel="nofollow  external"', 'nofollow  external'],
    ['another target gets none', 'target="_self"', null],
    ['a new tab link gets both', 'target="_blank"', 'noopener noreferrer'],
    ['an empty rel', 'target="_blank" rel=""', 'noopener noreferrer'],
    ['any case of the target', 'target="_BLANK"', 'noopener noreferrer'],
    ['only what is missing, after its own', 'target="_blank" rel="nofollow NoOpener"', 'nofollow NoOpener noreferrer'],
    ['nothing missing', 'target="_blank" rel="noreferrer noopener sponsored"', 'noreferrer noopener sponsored'],
  ])('loaded: %s', (_, attributes, rel) => {
    expect(edited(`<p><a ${attributes} href="/a">Hello</a></p>`).getJSON().content![0].content![0].marks![0].attrs!.rel).toBe(rel)
  })

  test.each([
    ['a new link', 'Hello', null, '<a href="/b">Hello</a>'],
    ['a new link in a new tab', 'Hello', '_blank', '<a target="_blank" rel="noopener noreferrer" href="/b">Hello</a>'],
    ['its own rel stays', '<a rel="sponsored" href="/a">Hello</a>', null, '<a rel="sponsored" href="/b">Hello</a>'],
    ['its own rel, now in a new tab', '<a rel="sponsored" href="/a">Hello</a>', '_blank', '<a target="_blank" rel="sponsored noopener noreferrer" href="/b">Hello</a>'],
  ])('set: %s', (_, before, target, after) => {
    edited(`<p>${before} there</p>`).chain().setTextSelection({ from: 1, to: 6 }).setLink({ href: '/b', target }).run()

    expect(editor!.getHTML()).toBe(`<p>${after} there</p>`)
  })

  test('an unsafe address is still refused', () => {
    edited('<p>Hello</p>').chain().selectAll().setLink({ href: 'javascript:alert(1)', target: '_blank' }).run()

    expect(editor!.getHTML()).toBe('<p>Hello</p>')
  })
})
