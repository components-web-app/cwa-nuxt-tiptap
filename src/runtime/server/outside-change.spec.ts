// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { Transform } from '@tiptap/pm/transform'
import type { Node } from '@tiptap/pm/model'
import { updateYFragment } from '@tiptap/y-tiptap'
import { createTexts } from './text'
import { FIELD } from './y-document'

const texts = createTexts([])

function docOf(html: string) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, texts.seed(html))
  return doc
}

function find(node: Node, text: string, nth = 0) {
  const found: number[] = []
  node.descendants((child, pos) => {
    for (let index = child.isText ? child.text!.indexOf(text) : -1; index >= 0; index = child.text!.indexOf(text, index + 1)) {
      found.push(pos + index)
    }
  })
  return found[nth]!
}

function edit(doc: Y.Doc, change: (tr: Transform) => unknown) {
  const tr = new Transform(texts.read(doc))
  change(tr)
  doc.transact(() => updateYFragment(doc, doc.getXmlFragment(FIELD), tr.doc, { mapping: new Map(), isOMark: new Map() }))
}

const type = (doc: Y.Doc, after: string, text: string, nth = 0) => edit(doc, tr => tr.insert(find(tr.doc, after, nth) + after.length, texts.schema.text(text)))
const erase = (doc: Y.Doc, text: string) => edit(doc, tr => tr.delete(find(tr.doc, text), find(tr.doc, text) + text.length))

function take(doc: Y.Doc, replaced: string, stored: string) {
  Y.applyUpdate(doc, texts.outside(doc, replaced, stored))
}

function exchange(one: Y.Doc, other: Y.Doc) {
  const [toOther, toOne] = [Y.encodeStateAsUpdate(one, Y.encodeStateVector(other)), Y.encodeStateAsUpdate(other, Y.encodeStateVector(one))]
  Y.applyUpdate(other, toOther)
  Y.applyUpdate(one, toOne)
}

const html = (doc: Y.Doc) => texts.toHtml(doc)
const wordsOf = (source: string | null) => (source ?? '').replace(/<[^>]+>/g, ' ').match(/\S+/g) ?? []

describe('a change made outside, taken in from the HTML it replaced to the HTML it stored', () => {
  test('brings a document that has nothing more than the replaced HTML to the stored HTML', () => {
    const doc = docOf('<h1>Title</h1><p>First paragraph</p>')

    take(doc, '<h1>Title</h1><p>First paragraph</p>', '<h1>Title</h1><p>First paragraph, edited</p>')

    expect(wordsOf(html(doc))).toEqual(['Title', 'First', 'paragraph,', 'edited'])
  })

  test('keeps, once, what the document has that the replaced HTML had not, in the paragraph the change edited', () => {
    const doc = docOf('<p>First paragraph</p>')
    type(doc, 'First', ' typed')

    take(doc, '<p>First paragraph</p>', '<p>First paragraph, edited</p>')

    expect(html(doc)).toBe('<p>First typed paragraph, edited</p>')
  })

  test('removes what the change removed and keeps what was typed since beside it', () => {
    const doc = docOf('<p>one two three</p>')
    type(doc, 'three', ' four')

    take(doc, '<p>one two three</p>', '<p>one three</p>')

    expect(html(doc)).toBe('<p>one three four</p>')
  })

  test('takes the change in beside a word deleted from the document since the replaced HTML, and leaves that word deleted', () => {
    const doc = docOf('<p>alpha beta gamma</p>')
    erase(doc, 'beta ')

    take(doc, '<p>alpha beta gamma</p>', '<p>alpha beta added gamma</p>')

    expect([html(doc), doc.store.pendingStructs]).toEqual(['<p>alpha added gamma</p>', null])
  })

  test('leaves a word deleted since deleted when the change only marks it', () => {
    const doc = docOf('<p>alpha beta gamma</p>')
    erase(doc, ' beta')

    take(doc, '<p>alpha beta gamma</p>', '<p>alpha <strong>beta</strong> gamma</p>')

    expect(html(doc)).toBe('<p>alpha gamma</p>')
  })

  test('keeps words whole when the change ends in the letters it replaced, right before what was typed since', () => {
    const doc = docOf('<p>Start o1</p>')
    type(doc, 'o1', ' t3')

    take(doc, '<p>Start o1</p>', '<p>Start o2</p>')

    expect(html(doc)).toBe('<p>Start o2 t3</p>')
  })

  test('removes a word the change removed and keeps the word typed since beside it apart', () => {
    const doc = docOf('<p>t2 Start</p>')
    type(doc, 't2 ', 't1 ')

    take(doc, '<p>t2 Start</p>', '<p>Start</p>')

    expect(html(doc)).toBe('<p>t1 Start</p>')
  })

  test('keeps typing not saved yet inside words the change removed', () => {
    const doc = docOf('<p>one two three four</p>')
    type(doc, 'two', ' typed')

    take(doc, '<p>one two three four</p>', '<p>one four</p>')

    expect(html(doc)).toBe('<p>one typed four</p>')
  })

  test('makes a paragraph a heading as the change did, and keeps the typing in it', () => {
    const doc = docOf('<p>one</p>')
    type(doc, 'one', ' typed')

    take(doc, '<p>one</p>', '<h2>one</h2>')

    expect(html(doc)).toBe('<h2>one typed</h2>')
  })

  test('takes the change into a paragraph the document made a heading since, and keeps the heading', () => {
    const doc = docOf('<p>one</p><p>two</p>')
    edit(doc, tr => tr.setBlockType(find(tr.doc, 'two'), find(tr.doc, 'two'), texts.schema.nodes.heading!, { level: 2 }))

    take(doc, '<p>one</p><p>two</p>', '<p>one</p><p>two added</p>')

    expect([wordsOf(html(doc)), html(doc)!.includes('<h2')]).toEqual([['one', 'two', 'added'], true])
  })
})

describe('a change made outside to a quote the document added paragraphs to', () => {
  test('removes the word the change removed and keeps the paragraphs added before and after it', () => {
    const doc = docOf('<blockquote><p>Start</p><p>Start o1</p></blockquote>')
    edit(doc, (tr) => {
      tr.insert(find(tr.doc, 'o1') + 3, texts.schema.nodes.paragraph!.create(null, texts.schema.text('t2')))
      tr.insert(find(tr.doc, 'Start', 1) - 1, texts.schema.nodes.paragraph!.create(null, texts.schema.text('t3')))
    })

    take(doc, '<blockquote><p>Start</p><p>Start o1</p></blockquote>', '<blockquote><p>Start</p><p>Start</p></blockquote>')

    expect(html(doc)).toBe('<blockquote><p>Start</p><p>t3</p><p>Start</p><p>t2</p></blockquote>')
  })
})

describe('typing not saved yet in a block the change removed', () => {
  test('is kept, once, where that paragraph was, and every other word once', () => {
    const doc = docOf('<p>first</p><p>second</p><p>third</p>')
    type(doc, 'second', ' typed')

    take(doc, '<p>first</p><p>second</p><p>third</p>', '<p>first</p><p>third</p>')

    expect(html(doc)).toBe('<p>first</p><p>typed</p><p>third</p>')
  })

  test('is kept from an inner paragraph of a quote', () => {
    const doc = docOf('<blockquote><p>one</p><p>two</p></blockquote>')
    type(doc, 'two', ' typed')

    take(doc, '<blockquote><p>one</p><p>two</p></blockquote>', '<blockquote><p>one</p></blockquote>')

    expect(wordsOf(html(doc))).toEqual(['one', 'typed'])
  })

  test('is kept from a list item', () => {
    const doc = docOf('<ul><li><p>one</p></li><li><p>two</p></li></ul>')
    type(doc, 'two', ' typed')

    take(doc, '<ul><li><p>one</p></li><li><p>two</p></li></ul>', '<ul><li><p>one</p></li></ul>')

    expect(wordsOf(html(doc))).toEqual(['one', 'typed'])
  })

  test('keeps apart the words of one run typed in marks and out of them', () => {
    const doc = docOf('<p>one</p><p>two</p>')
    edit(doc, tr => tr.insert(find(tr.doc, 'two') + 3, [texts.schema.text(' t1', [texts.schema.marks.bold!.create()]), texts.schema.text(' t2')]))

    take(doc, '<p>one</p><p>two</p>', '<p>one</p>')

    expect(html(doc)).toBe('<p>one</p><p><strong>t1</strong> t2</p>')
  })

  test('keeps each word apart and its marks', () => {
    const doc = docOf('<p>one</p><p>two</p>')
    edit(doc, (tr) => {
      tr.insert(find(tr.doc, 'two') + 3, texts.schema.text(' t2'))
      tr.insert(find(tr.doc, 'two'), [texts.schema.text('t1', [texts.schema.marks.bold!.create()]), texts.schema.text(' ')])
    })

    take(doc, '<p>one</p><p>two</p>', '<p>one</p>')

    expect([wordsOf(html(doc)), html(doc)!.includes('<strong>t1</strong>')]).toEqual([['one', 't1', 't2'], true])
  })
})

describe('a change made outside, taken in by one server while another types', () => {
  test('keeps what another server typed, not yet received, inside a paragraph this server had not saved', () => {
    const [one, two] = [docOf('<p>Start</p>'), docOf('<p>Start</p>')]
    edit(one, tr => tr.insert(tr.doc.content.size, texts.schema.nodes.paragraph!.create(null, texts.schema.text('two'))))
    exchange(one, two)
    type(two, 'two', ' four', 0)

    Y.applyUpdate(two, texts.outside(one, '<p>Start</p>', '<p>Start added</p>'))
    exchange(one, two)

    expect([html(one), html(two)]).toEqual(['<p>Start added</p><p>two four</p>', '<p>Start added</p><p>two four</p>'])
  })

  test('puts what replaces words where the first of them was, apart from what another server typed after the last', () => {
    const results = Array.from({ length: 20 }, () => {
      const [one, two] = [docOf('<p>Start o1 o2</p>'), docOf('<p>Start o1 o2</p>')]
      type(two, 'o2', ' t4')

      take(one, '<p>Start o1 o2</p>', '<p>Start o3</p>')
      exchange(one, two)
      return [html(one), html(two)]
    })

    expect(new Set(results.flat())).toEqual(new Set(['<p>Start o3 t4</p>']))
  })

  test('removes words the change removed and keeps a word typed beside them on another server, whichever comes first', () => {
    const results = Array.from({ length: 20 }, () => {
      const [one, two] = [docOf('<p>Start</p>'), docOf('<p>Start</p>')]
      take(one, '<p>Start</p>', '<p>Start o1 o2</p>')
      type(two, 'Start', ' t4')
      exchange(one, two)

      take(two, '<p>Start o1 o2</p>', '<p>Start</p>')
      exchange(one, two)
      return [html(one), html(two)]
    })

    expect(new Set(results.flat())).toEqual(new Set(['<p>Start t4</p>']))
  })

  test('is the same document on two servers that each take the edit made by the other', () => {
    const [one, two] = [docOf('<p>First paragraph</p>'), docOf('<p>First paragraph</p>')]
    type(one, 'First', ' typed')
    exchange(one, two)

    Y.applyUpdate(two, texts.outside(one, '<p>First paragraph</p>', '<p>First paragraph, edited</p>'))
    exchange(one, two)

    expect([html(one), html(two)]).toEqual(['<p>First typed paragraph, edited</p>', '<p>First typed paragraph, edited</p>'])
  })
})
