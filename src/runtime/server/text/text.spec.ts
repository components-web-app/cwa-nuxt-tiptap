import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createTexts } from './text'

const texts = createTexts([{ toStoredHtml: html => html.replace('<p>Tidy</p>', '<p>Tidied</p>') }])

function stored(html: string | null) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, texts.seed(html))
  return texts.toHtml(doc)
}

describe('the HTML the server makes', () => {
  test.each([
    ['<h2 id="a">Title</h2><p>Hello  there</p>'],
    ['<p>a<br>b</p><ul><li><p>x</p></li></ul>'],
    ['<p><a target="_blank" rel="noopener noreferrer" href="/x">l</a></p>'],
  ])('is what the editor stores: %s', (html) => {
    expect(stored(html)).toBe(html)
  })

  test('an empty text is stored as nothing, and the site\'s toStoredHtml applies', () => {
    expect([stored(''), stored(null), stored('<p>Tidy</p>')]).toEqual([null, null, '<p>Tidied</p>'])
  })

  test('a document shows only the HTML it holds', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, texts.seed('<p>One</p>'))
    expect([texts.shows(doc, '<p>One</p>'), texts.shows(doc, '<p>Two</p>')]).toEqual([true, false])
  })
})
