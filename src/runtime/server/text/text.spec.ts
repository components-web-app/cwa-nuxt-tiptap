import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createTexts } from './text'
import { FIELD } from './y-document'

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
    ['<h2 id="a" class="title" title="A">T</h2><p class="lead" title="P"><strong class="b" title="B">s</strong> <em class="i">e</em> <a class="l" title="L" href="/x">l</a></p><ul class="list"><li class="item" title="I"><p>x</p></li></ul>'],
    ['<p title="2024">a</p><p class="true" title="1.50">b</p>'],
  ])('is what the editor stores: %s', (html) => {
    expect(stored(html)).toBe(html)
  })

  test('an empty text is stored as nothing, and the site\'s toStoredHtml applies', () => {
    expect([stored(''), stored(null), stored('<p>Tidy</p>')]).toEqual([null, null, '<p>Tidied</p>'])
  })

  test('a heading id, lang or dir a window wrote straight into the shared text is stored only if the editor would read it from HTML', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, texts.seed('<h2 id="kept">T</h2><p><span lang="fr" dir="rtl">x</span></p><h3 id="also">U</h3><p><span lang="de">y</span></p>'))
    const fragment = doc.getXmlFragment(FIELD)
    ;(fragment.get(0) as Y.XmlElement).setAttribute('id', '1 not an id')
    ;((fragment.get(1) as Y.XmlElement).get(0) as Y.XmlText).format(0, 1, { language: { lang: 'not a language', dir: 'sideways' } })

    expect(texts.toHtml(doc)).toBe('<h2>T</h2><p>x</p><h3 id="also">U</h3><p><span lang="de">y</span></p>')
  })

  test('a change from outside that only adds a class or title is a change', () => {
    expect([texts.same('<p>x</p>', '<p class="a">x</p>'), texts.same('<p>x</p>', '<p title="a">x</p>')]).toEqual([false, false])
  })

  test('a document shows only the HTML it holds', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, texts.seed('<p>One</p>'))
    expect([texts.shows(doc, '<p>One</p>'), texts.shows(doc, '<p>Two</p>')]).toEqual([true, false])
  })
})
