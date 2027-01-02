import { afterEach, describe, expect, test } from 'vitest'
import { Editor, getSchema } from '@tiptap/core'
import { Collaboration } from '@tiptap/extension-collaboration'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { copyOf } from '../co-editing/copy'
import { keepInto, shownLost } from '../co-editing/keep-onto'
import { ownChanges } from '../co-editing/own-changes'
import { parseOptions, textExtensions } from './extensions'
import { fitsWith } from './keep-fits'

const schema = getSchema(textExtensions(false))
const fits = fitsWith(schema)
const editors: Editor[] = []

function liveOn(html: string, clientID: number) {
  const doc = new Y.Doc({ gc: false })
  doc.clientID = 1
  const editor = new Editor({ element: document.createElement('div'), parseOptions, extensions: [...textExtensions(true), Collaboration.configure({ document: doc })] })
  editors.push(editor)
  editor.commands.setContent(html)
  doc.clientID = clientID
  return { doc, own: ownChanges(doc, origin => origin === 'room'), editor }
}

function takeOut(doc: Y.Doc) {
  const op = copyOf(doc)
  op.clientID = 9001
  const own = (op.store.clients.get(doc.clientID) ?? []).filter((struct): struct is Y.Item => struct instanceof Y.Item && !struct.deleted)
  op.transact(transaction => own.forEach(item => item.delete(transaction)))
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(op, Y.encodeStateVector(doc)), 'room')
}

function lostAfter(live: ReturnType<typeof liveOn>, typed: () => void) {
  typed()
  const before = copyOf(live.doc)
  takeOut(live.doc)
  return { ...shownLost(before, live.own.lostIn(live.doc, before)), before }
}

const jsonOf = (doc: Y.Doc) => yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment('default'), schema).toJSON()

afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy())
})

describe('putting a window\'s words back as its own typing', () => {
  test('Keep mine writes under the editor\'s ID after its last clock, never reusing one', () => {
    const live = liveOn('<p>Hello there</p>', 4242)
    const shown = lostAfter(live, () => live.editor.commands.insertContentAt(7, 'big '))
    live.editor.commands.insertContentAt(live.editor.state.doc.content.size - 1, ' again')
    const last = Y.getState(live.doc.store, live.doc.clientID)
    const written: Y.ID[] = []
    live.doc.on('update', (update: Uint8Array) => written.push(...Y.decodeUpdate(update).structs.map(struct => struct.id)))

    const kept = keepInto(live.doc, { words: shown.words, lost: shown.lost! }, { fits, named: new Set([live.doc.clientID]) })

    expect([kept, written.length > 0, written.every(id => id.client === 4242 && id.clock >= last), live.editor.getText()]).toEqual([true, true, true, 'Hello big there again'])
  })

  test('Keep mine puts back lost headings, marks and an Enter as they were typed', () => {
    const live = liveOn('<p>Hello there</p>', 4343)
    const typed = () => live.editor.chain().insertContentAt(0, '<h2>A <em>title</em></h2>').insertContentAt(live.editor.state.doc.content.size - 7, '<strong>bold</strong> ').run()
    const shown = lostAfter(live, () => (typed(), live.editor.chain().setTextSelection(live.editor.state.doc.content.size - 1).splitBlock().insertContent('and more').run()))

    const kept = keepInto(live.doc, { words: shown.words, lost: shown.lost! }, { fits, named: new Set([live.doc.clientID]) })

    expect([kept, jsonOf(live.doc)]).toEqual([true, jsonOf(shown.before)])
  })

  test('a text that reads whole through the schema fits, one holding what the schema can\'t read doesn\'t, and reading it changes nothing', () => {
    const whole = liveOn('<p>Hello</p>', 4444).doc
    const stray = copyOf(whole)
    stray.transact(() => stray.getXmlFragment('default').insert(1, [new Y.XmlText('stray')]))
    const before = Y.encodeStateAsUpdate(stray)

    expect([fits(whole), fits(stray), Y.encodeStateAsUpdate(stray)]).toEqual([true, false, before])
  })

  test('a text holding a node the schema doesn\'t know, which reading it would drop, doesn\'t fit, and reading it changes nothing', () => {
    const unknown = copyOf(liveOn('<p>Hello</p>', 4545).doc)
    unknown.transact(() => unknown.getXmlFragment('default').insert(1, [new Y.XmlElement('marquee')]))
    const before = Y.encodeStateAsUpdate(unknown)

    expect([fits(unknown), Y.encodeStateAsUpdate(unknown)]).toEqual([false, before])
  })
})
