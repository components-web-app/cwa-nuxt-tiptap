// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { nextTick, shallowRef } from 'vue'
import { Editor } from '@tiptap/core'
import { parseOptions, textExtensions } from './extensions'
import { useMarkPopover } from './mark-popover'

const editors: Editor[] = []

afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy())
  document.body.innerHTML = ''
})

function languagePopover(content: string) {
  const element = document.createElement('div')
  document.body.append(element)
  const editor = shallowRef(new Editor({ element, content, parseOptions, extensions: textExtensions(false) }))
  editors.push(editor.value)
  const popover = useMarkPopover(() => editor.value, 'language', {
    read: ({ lang, dir }) => ({ lang: (lang ?? null) as string | null, dir: (dir ?? null) as string | null }),
    set: (chain, { lang, dir }: { lang: string, dir?: 'ltr' | 'rtl' }) => chain.setLanguage({ lang, dir: dir ?? null }),
    unset: chain => chain.unsetLanguage(),
  })
  return { editor: editor.value, popover }
}

function buttonAt(left: number, bottom: number) {
  const button = document.createElement('button')
  button.getBoundingClientRect = () => ({ left, bottom }) as DOMRect
  return { currentTarget: button } as unknown as MouseEvent
}

describe('a popover that sets one mark', () => {
  test('opens under its button with the mark\'s current attributes', () => {
    const { editor, popover } = languagePopover('<p>Say <span lang="fr" dir="ltr">bonjour</span> <a href="/a">now</a></p>')
    const closed = [popover.open.value, popover.at.value, { ...popover.attributes.value }]
    editor.commands.setTextSelection(7)

    popover.show(buttonAt(12, 40))

    expect([closed, popover.open.value, popover.at.value, popover.attributes.value]).toEqual([[false, undefined, { lang: null, dir: null }], true, { x: 12, y: 40 }, { lang: 'fr', dir: 'ltr' }])
  })

  test('Apply and Remove change only that mark, across the whole of it', () => {
    const { editor, popover } = languagePopover('<p>Say <a href="/a"><span lang="fr">bonjour</span></a> now</p>')
    editor.commands.setTextSelection(7)

    popover.apply({ lang: 'de', dir: 'ltr' })
    const applied = editor.getHTML()
    popover.remove()

    expect([applied, editor.getHTML()]).toEqual([
      '<p>Say <a href="/a"><span lang="de" dir="ltr">bonjour</span></a> now</p>',
      '<p>Say <a href="/a">bonjour</a> now</p>',
    ])
  })

  test('closing it focuses the editor', async () => {
    const { editor, popover } = languagePopover('<p>Hello</p>')
    popover.show(buttonAt(0, 0))
    await nextTick()
    const before = editor.view.hasFocus()

    popover.open.value = false

    await vi.waitFor(() => expect([before, editor.view.hasFocus()]).toEqual([false, true]))
  })
})
