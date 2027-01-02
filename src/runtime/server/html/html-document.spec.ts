import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { HtmlDocument } from './html-document'

const html = new HtmlDocument([{ toStoredHtml: stored => stored.replace('<p>Tidy</p>', '<p>Tidied</p>') }])

function stored(from: string | null) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, html.seed(from))
  return html.toHtml(doc)
}

describe('a shared document made from stored HTML', () => {
  test.each([
    ['<h2 id="a">Title</h2><p>Hello  there</p>'],
    ['<p>a<br>b</p><ul><li><p>x</p></li></ul>'],
    ['<p><a target="_blank" rel="noopener noreferrer" href="/x">l</a></p>'],
    ['<p><strong class="b" title="B">s</strong> <em>e</em> <u>u</u> <span lang="cy">Bore da</span></p>'],
  ])('gives back the same HTML: %s', (from) => {
    expect(stored(from)).toBe(from)
  })

  test('an empty text is stored as nothing, and the site\'s toStoredHtml applies', () => {
    expect([stored(''), stored(null), stored('<p>Tidy</p>')]).toEqual([null, null, '<p>Tidied</p>'])
  })

  test('the same HTML seeds the same document on every server, so two servers loading it at once never double it', () => {
    const one = new Y.Doc()
    Y.applyUpdate(one, html.seed('<p>Once</p>'))
    Y.applyUpdate(one, html.seed('<p>Once</p>'))

    expect(html.toHtml(one)).toBe('<p>Once</p>')
  })

  test('replacing the HTML changes only what differs, and names the change\'s origin', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, html.seed('<p>Keep this</p><p>Old</p>'))
    const kept = doc.getXmlFragment('default').get(0)
    const origins: unknown[] = []
    doc.on('afterTransaction', transaction => origins.push(transaction.origin))

    html.replace(doc, '<p>Keep this</p><p>New</p>', 'op')

    expect([html.toHtml(doc), doc.getXmlFragment('default').get(0) === kept, origins]).toEqual(['<p>Keep this</p><p>New</p>', true, ['op']])
  })

  test('the hash and sameness of HTML ignore how it was written', () => {
    expect([html.hash('<p>a</p>') === html.hash('<p>a</p>'), html.hash('<p>a</p>') === html.hash('<p>b</p>'), html.same('<p>a</p>', '<p>a</p>'), html.same('<p>a</p>', '<p><strong>a</strong></p>')]).toEqual([true, false, true, false])
  })
})
