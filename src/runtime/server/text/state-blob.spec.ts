import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { decodeStateBlob, encodeStateBlob, STATE_LIMIT, StateTooLarge } from './state-blob'

function update(text: string) {
  const doc = new Y.Doc()
  doc.getText('default').insert(0, text)
  return Y.encodeStateAsUpdate(doc)
}

describe('the blob a version\'s row holds in its state', () => {
  test('holds the Yjs state, the epoch and the term, and reads back as them', () => {
    const blob = { y: update('Hello'), epoch: 4, term: 9 }

    expect(decodeStateBlob(encodeStateBlob(blob))).toEqual(blob)
  })

  test('a live version\'s blob names the draft its room is edited beside, and reads back with it', () => {
    const blob = { y: update('Hello'), epoch: 2, term: 3, beside: '/_api/component/html_contents/1-draft-1' }

    expect([decodeStateBlob(encodeStateBlob(blob)), decodeStateBlob(JSON.stringify({ y: 'AAA=', epoch: 0, term: 1, beside: 4 }))]).toEqual([blob, undefined])
  })

  test('holds nothing else, so nothing in it can lock a text', () => {
    expect(Object.keys(JSON.parse(encodeStateBlob({ y: update('A'), epoch: 0, term: 1 }))).sort()).toEqual(['epoch', 'term', 'y'])
  })

  test.each([
    ['no state', undefined],
    ['an empty state', ''],
    ['the alpha form of a row', JSON.stringify({ cwa: 3, versions: { '/_api/component/html_contents/1': { doc: 'AAA=', ledger: { claims: [] } } } })],
    ['text that is not JSON', 'AQID'],
    ['a state that is not base64', JSON.stringify({ y: 'not base64!', epoch: 0, term: 1 })],
    ['an epoch that is text', JSON.stringify({ y: 'AAA=', epoch: '0', term: 1 })],
    ['a negative term', JSON.stringify({ y: 'AAA=', epoch: 0, term: -1 })],
    ['no term', JSON.stringify({ y: 'AAA=', epoch: 0 })],
  ])('%s reads as no blob', (_reason, state) => {
    expect(decodeStateBlob(state)).toBeUndefined()
  })

  test('a blob of exactly 8 MB is written, and one a character longer is refused before the API sees it, naming its size', () => {
    const y = new Uint8Array(6_291_435)
    const whole = encodeStateBlob({ y, epoch: 10, term: 0 })
    const refused = (() => {
      try {
        return encodeStateBlob({ y, epoch: 100, term: 0 })
      }
      catch (error) {
        return error
      }
    })()

    expect([whole.length, refused instanceof StateTooLarge, (refused as StateTooLarge).size]).toEqual([STATE_LIMIT, true, STATE_LIMIT + 1])
  })
})
