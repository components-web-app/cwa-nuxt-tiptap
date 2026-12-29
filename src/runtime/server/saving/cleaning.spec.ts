import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createTexts } from '../text/text'
import { cleaned } from './cleaning'

const texts = createTexts([])

function docOf(html: string) {
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, texts.seed(html))
  return doc
}

describe('the cleaning rule', () => {
  test('gives the change from the sent state to the stored HTML, and the state and snapshot holding it', () => {
    const doc = docOf('<p>Start evil words</p>')
    const sent = Y.encodeStateAsUpdate(doc)

    const { update, y, snapshot } = cleaned(sent, '<p>Start words</p>', texts)
    const check = new Y.Doc({ gc: false })
    Y.applyUpdate(check, y)
    Y.applyUpdate(doc, update)

    expect([texts.toHtml(doc), texts.toHtml(check), Y.equalSnapshots(snapshot, Y.snapshot(check))]).toEqual(['<p>Start words</p>', '<p>Start words</p>', true])
  })

  test('its change, put into a room that has typed on since the send, keeps that typing', () => {
    const doc = docOf('<p>Start evil words</p>')
    const sent = Y.encodeStateAsUpdate(doc)
    doc.transact(() => texts.replace(doc, '<p>Start evil words and more</p>'))

    Y.applyUpdate(doc, cleaned(sent, '<p>Start words</p>', texts).update)

    expect(texts.toHtml(doc)).toBe('<p>Start words and more</p>')
  })
})
