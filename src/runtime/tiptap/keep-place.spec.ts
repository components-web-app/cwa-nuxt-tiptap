import { afterEach, describe, expect, test } from 'vitest'
import { Editor, createDocument, getSchema } from '@tiptap/core'
import { Collaboration } from '@tiptap/extension-collaboration'
import { prosemirrorToYDoc, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { copyOf } from '../co-editing/copy'
import { keepInto, shownOnto } from '../co-editing/keep-onto'
import { ownChanges } from '../co-editing/own-changes'
import { parseOptions, textExtensions } from './extensions'
import { placeWith } from './keep-place'

const schema = getSchema(textExtensions(false))
const place = placeWith(schema)
const editors: Editor[] = []

function liveOn(html: string, clientID: number) {
  const doc = new Y.Doc({ gc: false })
  doc.clientID = clientID
  const own = ownChanges(doc, origin => origin === 'room')
  const editor = new Editor({ element: document.createElement('div'), parseOptions, extensions: [...textExtensions(true), Collaboration.configure({ document: doc })] })
  editors.push(editor)
  editor.commands.setContent(html)
  return { doc, own, editor }
}

const wordsOf = (html: string) => prosemirrorToYDoc(createDocument(html, schema, parseOptions), 'default')
const jsonOf = (doc: Y.Doc) => yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment('default'), schema).toJSON()

afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy())
})

describe('putting a window\'s words back as its own typing', () => {
  test('placing words into a copy writes under the editor\'s ID after its last clock, never reusing one', () => {
    const { doc, own, editor } = liveOn('<p>Hello there</p>', 4242)
    const onto = shownOnto(copyOf(doc), Y.createDeleteSet()).onto!
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, ' again')
    const last = Y.getState(doc.store, doc.clientID)
    const written: Y.ID[] = []
    doc.on('update', (update: Uint8Array) => written.push(...Y.decodeUpdate(update).structs.map(struct => struct.id)))

    const kept = keepInto(doc, { words: wordsOf('<p>Hello big there</p>'), onto }, { place, mine: own.clients, named: new Set([doc.clientID]) })

    expect([kept, doc.clientID, own.clients.has(4242), written.length > 0, written.every(id => id.client === 4242 && id.clock >= last), editor.getText()]).toEqual([true, 4242, true, true, true, 'Hello big there again'])
  })

  test('placing words with marks, headings and Enter keeps their marks and structure', () => {
    const { doc, own } = liveOn('<p>Hello there</p>', 4343)
    const onto = shownOnto(copyOf(doc), Y.createDeleteSet()).onto!
    const words = wordsOf('<h2>A <em>title</em></h2><p>Hello <strong>bold</strong> there</p><p>and more</p>')

    const kept = keepInto(doc, { words, onto }, { place, mine: own.clients, named: new Set([doc.clientID]) })

    expect([kept, jsonOf(doc)]).toEqual([true, jsonOf(words)])
  })
})
