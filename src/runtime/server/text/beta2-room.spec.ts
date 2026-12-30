// @vitest-environment happy-dom
import { afterEach, describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { Editor } from '@tiptap/core'
import { Collaboration } from '@tiptap/extension-collaboration'
import { createTexts } from './text'
import { planLoad } from '../owner/load-rule'
import { parseOptions, textExtensions } from '../../tiptap/extensions'

const HTML = '<p><strong>b</strong> <a href="/x" title="t">l</a></p>'
const BETA2 = {
  htmlHash: '1ugyxx6',
  y: 'AQnb+pbzCAAHAQdkZWZhdWx0AwlwYXJhZ3JhcGgHANv6lvMIAAYGANv6lvMIAQRib2xkAnt9hNv6lvMIAgFihtv6lvMIAwRib2xkBG51bGyE2/qW8wgEASCG2/qW8wgFBGxpbms/eyJocmVmIjoiL3giLCJ0YXJnZXQiOm51bGwsInJlbCI6bnVsbCwiY2xhc3MiOm51bGwsInRpdGxlIjoidCJ9hNv6lvMIBgFshtv6lvMIBwRsaW5rBG51bGwA',
}

const texts = createTexts([])
let editor: Editor | undefined

function beta2Room() {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Buffer.from(BETA2.y, 'base64'))
  return doc
}

afterEach(() => {
  editor?.destroy()
  editor = undefined
  document.body.innerHTML = ''
})

describe('a room beta.2 seeded from a text with a bold word and a link with a title', () => {
  test('loads with no change from outside', () => {
    const row = { iri: '/_/collaboration_states/1', version: 3, forVersion: 4, htmlHash: BETA2.htmlHash, state: '', y: Buffer.from(BETA2.y, 'base64'), gen: 0, lineage: 'l-1', term: 2, server: 's', ops: 0 }
    const live = { iri: '/_api/component/html_contents/1', item: { html: HTML, _metadata: { version: 4 } } }

    expect(planLoad({ found: { live, liveRow: row }, field: 'html', hash: texts.hash, newLineage: () => 'l-new' }).outside).toBe(false)
  })

  test.each([
    ['in the bold word', 2, 2, '<p><strong>bx</strong> <a href="/x" title="t">l</a></p>'],
    ['over the link\'s text', 3, 4, '<p><strong>b</strong> <a href="/x" title="t">x</a></p>'],
  ])('one key typed %s gives the same HTML in the window and on the server', (_, from, to, html) => {
    const doc = beta2Room()
    editor = new Editor({ element: document.body.appendChild(document.createElement('div')), parseOptions, extensions: [...textExtensions(true), Collaboration.configure({ document: doc })] })
    editor.view.dispatch(editor.state.tr.insertText('x', from, to))

    expect([editor.getHTML(), texts.toHtml(doc)]).toEqual([html, html])
  })
})
