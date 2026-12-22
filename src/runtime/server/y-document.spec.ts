// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createDocument, getHTMLFromFragment, getSchema } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { encodeUpdate } from '../co-editing/shared-text'
import { FIELD, outsideEdit, seedClientId, seedUpdate } from './y-document'

const extensions = [StarterKit]
const schema = getSchema(extensions)

function html(doc: Y.Doc) {
  return getHTMLFromFragment(yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(FIELD), schema).content, schema)
}

function exchange(one: Y.Doc, other: Y.Doc) {
  const toOther = Y.encodeStateAsUpdate(one, Y.encodeStateVector(other))
  const toOne = Y.encodeStateAsUpdate(other, Y.encodeStateVector(one))
  Y.applyUpdate(other, toOther)
  Y.applyUpdate(one, toOne)
}

function randomlySeeded(source: string) {
  const doc = new Y.Doc()
  prosemirrorToYXmlFragment(createDocument(source, schema), doc.getXmlFragment(FIELD))
  return doc
}

function seeded(source: string, clientId?: number) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, seedUpdate(source, createDocument(source, schema), clientId))
  return doc
}

const STORED = '<h1>Title</h1><p>First paragraph</p>'
const SAVED_SINCE = '<h1>Title</h1><p>First paragraph, edited</p>'

describe('two tabs building their Yjs document from the same stored HTML (#435 question 3)', () => {
  test('seeding independently doubles the content when the tabs merge', () => {
    const one = randomlySeeded(STORED)
    const other = randomlySeeded(STORED)

    exchange(one, other)

    expect(html(one)).toBe(html(other))
    expect(html(one)).toBe('<h1>Title</h1><p>First paragraph</p><h1>Title</h1><p>First paragraph</p>')
  })

  test('seeding under one fixed client ID gives identical updates, so merging does not double', () => {
    expect(seedUpdate(STORED, createDocument(STORED, schema), 1)).toEqual(seedUpdate(STORED, createDocument(STORED, schema), 1))
    const one = seeded(STORED, 1)
    const other = seeded(STORED, 1)
    one.getXmlFragment(FIELD).insert(0, [new Y.XmlElement('paragraph')])

    exchange(one, other)

    expect(html(one)).toBe('<p></p><h1>Title</h1><p>First paragraph</p>')
    expect(html(other)).toBe(html(one))
  })

  test('seeding under one fixed client ID from HTML that changed between the loads leaves the tabs disagreeing for good', () => {
    const one = seeded('<p>Hello world</p>', 1)
    const other = seeded('<p>Hullo world</p>', 1)

    exchange(one, other)
    exchange(one, other)

    expect(html(one)).toBe('<p>Hello world</p>')
    expect(html(other)).toBe('<p>Hullo world</p>')
  })

  test('seeding under one fixed client ID from HTML that changed between the loads can garble the text', () => {
    const one = seeded('<p>Hello world, longer</p>', 1)
    const other = seeded('<p>Hi</p>', 1)

    exchange(one, other)
    exchange(one, other)

    expect(html(other)).toBe('<p>Hillo world, longer</p>')
    expect(html(one)).not.toBe(html(other))
  })

  test('a client ID taken from the HTML keeps identical HTML identical and changed HTML apart, which doubles it', () => {
    expect(seedClientId(STORED)).toBe(seedClientId(STORED))
    expect(seedClientId(STORED)).not.toBe(seedClientId(SAVED_SINCE))
    const same = [seeded(STORED), seeded(STORED)] as const
    const changed = [seeded(STORED), seeded(SAVED_SINCE)] as const

    exchange(...same)
    exchange(...changed)

    expect(html(same[0])).toBe(STORED)
    expect(html(changed[0])).toBe(html(changed[1]))
    expect(html(changed[0]).match(/<h1>/g)).toHaveLength(2)
  })
})

describe('seeding with the editor\'s parse options (#435)', () => {
  test('spaces typed in a row are kept, as the editor shows them with pre-wrap', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, seedUpdate('<p>Hello  there,   Sam</p>', createDocument('<p>Hello  there,   Sam</p>', schema, { preserveWhitespace: true })))

    expect(html(doc)).toBe('<p>Hello  there,   Sam</p>')
  })
})

describe('how much rich text fits in one real-time event (#435 questions 2 and 3)', () => {
  function body(update: Uint8Array) {
    return JSON.stringify({ clientId: crypto.randomUUID(), event: 'yjs', iri: '/component/html_contents/1', data: { sv: 'AAAA', ds: 4294967295, update: encodeUpdate(update) } }).length
  }

  function article(paragraphs: number) {
    return Array.from({ length: paragraphs }, (_, i) => `<h2>Section ${i}</h2><p>Lorem ipsum dolor sit amet, <strong>consectetur</strong> adipiscing elit, sed do eiusmod tempor incididunt ut labore et <em>dolore magna</em> aliqua.</p>`).join('')
  }

  test('a seeded document of about 6 to 7 KB of HTML no longer fits in the API\'s 16 KB event body', () => {
    const fits = article(35)
    const tooLarge = article(40)

    expect(body(seedUpdate(fits, createDocument(fits, schema)))).toBeLessThan(16_384)
    expect(body(seedUpdate(tooLarge, createDocument(tooLarge, schema)))).toBeGreaterThan(16_384)
    expect(fits.length).toBeGreaterThan(6_000)
    expect(tooLarge.length).toBeLessThan(7_000)
  })

  test('editing at scattered positions makes the Yjs state many times larger than the text it holds', () => {
    const doc = new Y.Doc()
    const paragraph = new Y.XmlElement('paragraph')
    doc.getXmlFragment(FIELD).insert(0, [paragraph])
    const text = new Y.XmlText()
    paragraph.insert(0, [text])
    let state = 7
    const random = () => (state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296
    for (let i = 0; i < 2280; i++) {
      text.insert(Math.floor(random() * (text.length + 1)), 'x')
      random() < 0.2 && text.delete(Math.floor(random() * text.length), 1)
    }

    expect(text.length).toBeLessThan(2000)
    expect(body(Y.encodeStateAsUpdate(doc))).toBeGreaterThan(16_384)
  })
})

function textOf(doc: Y.Doc, index: number) {
  return (doc.getXmlFragment(FIELD).get(index) as Y.XmlElement).get(0) as Y.XmlText
}

function outside(doc: Y.Doc, replaced: string, stored: string) {
  Y.applyUpdate(doc, outsideEdit(doc, createDocument(replaced, schema), createDocument(stored, schema)))
}

describe('a change made outside, applied from the HTML it replaced to the HTML it stored', () => {
  test('brings a document that has nothing more than the replaced HTML to the stored HTML', () => {
    const doc = seeded(STORED)

    outside(doc, STORED, SAVED_SINCE)

    expect(html(doc)).toBe(SAVED_SINCE)
  })

  test('keeps, once, what the document has that the replaced HTML had not, in the paragraph the change edited', () => {
    const doc = seeded(STORED)
    textOf(doc, 1).insert(5, ' typed')

    outside(doc, STORED, SAVED_SINCE)

    expect(html(doc)).toBe('<h1>Title</h1><p>First typed paragraph, edited</p>')
  })

  test('removes what the change removed and keeps what was typed since beside it', () => {
    const doc = seeded('<p>one two three</p>')
    textOf(doc, 0).insert(13, ' four')

    outside(doc, '<p>one two three</p>', '<p>one three</p>')

    expect(html(doc)).toBe('<p>one three four</p>')
  })

  test('takes the change in beside a word deleted from the document since the replaced HTML, and leaves that word deleted', () => {
    const doc = seeded('<p>alpha beta gamma</p>')
    textOf(doc, 0).delete(6, 5)

    outside(doc, '<p>alpha beta gamma</p>', '<p>alpha beta added gamma</p>')

    expect([html(doc), doc.store.pendingStructs]).toEqual(['<p>alpha added gamma</p>', null])
  })

  test('keeps what was typed since in a paragraph the change removed, once, where that paragraph was, and every other word once', () => {
    const doc = seeded('<p>first</p><p>second</p><p>third</p>')
    textOf(doc, 1).insert(6, ' typed')

    outside(doc, '<p>first</p><p>second</p><p>third</p>', '<p>first</p><p>third</p>')

    expect(html(doc)).toBe('<p>first</p><p> typed</p><p>third</p>')
  })

  test('keeps words whole when the change ends in the letters it replaced, right before what was typed since', () => {
    const doc = seeded('<p>Start o1</p>')
    textOf(doc, 0).insert(8, ' t3')

    outside(doc, '<p>Start o1</p>', '<p>Start o2</p>')

    expect(html(doc)).toBe('<p>Start o2 t3</p>')
  })

  test('keeps what another server typed, not yet received, inside a paragraph this server had not saved', () => {
    const one = seeded('<p>Start</p>')
    const two = seeded('<p>Start</p>')
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText('two')])
    one.getXmlFragment(FIELD).insert(1, [paragraph])
    exchange(one, two)
    textOf(two, 1).insert(0, 'four ')

    Y.applyUpdate(two, outsideEdit(one, createDocument('<p>Start</p>', schema), createDocument('<p>Start added</p>', schema)))
    exchange(one, two)

    expect([html(one), html(two)]).toEqual(['<p>Start added</p><p>four two</p>', '<p>Start added</p><p>four two</p>'])
  })

  test('puts what replaces words where the first of them was, apart from what another server typed after the last', () => {
    const results = Array.from({ length: 20 }, () => {
      const one = seeded('<p>Start o1 o2</p>')
      const two = seeded('<p>Start o1 o2</p>')
      textOf(two, 0).insert(11, ' t4')

      Y.applyUpdate(one, outsideEdit(one, createDocument('<p>Start o1 o2</p>', schema), createDocument('<p>Start o3</p>', schema)))
      exchange(one, two)
      return [html(one), html(two)]
    })

    expect(new Set(results.flat())).toEqual(new Set(['<p>Start o3 t4</p>']))
  })

  test('removes words the change removed and keeps a word typed beside them on another server, whichever comes first', () => {
    const results = Array.from({ length: 20 }, () => {
      const one = seeded('<p>Start</p>')
      const two = seeded('<p>Start</p>')
      Y.applyUpdate(one, outsideEdit(one, createDocument('<p>Start</p>', schema), createDocument('<p>Start o1 o2</p>', schema)))
      textOf(two, 0).insert(5, ' t4')
      exchange(one, two)

      Y.applyUpdate(two, outsideEdit(two, createDocument('<p>Start o1 o2</p>', schema), createDocument('<p>Start</p>', schema)))
      exchange(one, two)
      return [html(one), html(two)]
    })

    expect(new Set(results.flat())).toEqual(new Set(['<p>Start t4</p>']))
  })

  test('removes a word the change removed with the space typed with it, keeping the word typed since beside it apart', () => {
    const doc = seeded('<p>t2 Start</p>')
    textOf(doc, 0).insert(3, 't1 ')

    outside(doc, '<p>t2 Start</p>', '<p>Start</p>')

    expect(html(doc)).toBe('<p>t1 Start</p>')
  })

  test('is the same document on two servers that each take the edit made by the other', () => {
    const one = seeded(STORED)
    const two = seeded(STORED)
    textOf(one, 1).insert(5, ' typed')
    exchange(one, two)

    Y.applyUpdate(two, outsideEdit(one, createDocument(STORED, schema), createDocument(SAVED_SINCE, schema)))
    exchange(one, two)

    expect([html(one), html(two)]).toEqual(['<h1>Title</h1><p>First typed paragraph, edited</p>', '<h1>Title</h1><p>First typed paragraph, edited</p>'])
  })
})
