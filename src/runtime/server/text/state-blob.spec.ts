import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { decodeStateBlob, encodeStateBlob, STATE_LIMIT, StateTooLarge } from './state-blob'

function update(text: string) {
  const doc = new Y.Doc()
  doc.getText('default').insert(0, text)
  return Y.encodeStateAsUpdate(doc)
}

const blobOf = (y: Uint8Array, more: Partial<Parameters<typeof encodeStateBlob>[0]> = {}) => ({ y, gen: 0, lineage: 'l-1', term: 9, server: 'server-a', ops: 4, ...more })

describe('the blob a version\'s row holds in its state', () => {
  test('holds the Yjs state, its generation and lineage, the term and the server that wrote it, and the op count, and reads back as them', () => {
    const blob = blobOf(update('Hello'), { gen: 2 })

    expect(decodeStateBlob(encodeStateBlob(blob))).toEqual(blob)
  })

  test('holds nothing else, so nothing in it can lock a text', () => {
    expect(Object.keys(JSON.parse(encodeStateBlob(blobOf(update('A'))))).sort()).toEqual(['gen', 'lineage', 'ops', 'server', 'term', 'y'])
  })

  test.each([
    ['no state', undefined],
    ['an empty state', ''],
    ['text that is not JSON', 'AQID'],
    ['a blob of a version\'s room, with an epoch and no lineage', JSON.stringify({ y: 'AAA=', epoch: 0, term: 1 })],
    ['a state that is not base64', JSON.stringify({ y: 'not base64!', gen: 0, lineage: 'l', term: 1, server: 's', ops: 0 })],
    ['a generation that is text', JSON.stringify({ y: 'AAA=', gen: '0', lineage: 'l', term: 1, server: 's', ops: 0 })],
    ['an empty lineage', JSON.stringify({ y: 'AAA=', gen: 0, lineage: '', term: 1, server: 's', ops: 0 })],
    ['no server', JSON.stringify({ y: 'AAA=', gen: 0, lineage: 'l', term: 1, ops: 0 })],
    ['a negative term', JSON.stringify({ y: 'AAA=', gen: 0, lineage: 'l', term: -1, server: 's', ops: 0 })],
    ['an op count that is not whole', JSON.stringify({ y: 'AAA=', gen: 0, lineage: 'l', term: 1, server: 's', ops: 1.5 })],
  ])('%s reads as no blob', (_reason, state) => {
    expect(decodeStateBlob(state)).toBeUndefined()
  })

  test('a blob of exactly 8 MB is written, and one a character longer is refused before the API sees it, naming its size', () => {
    const y = new Uint8Array(6_291_000)
    const short = encodeStateBlob(blobOf(y, { lineage: 'x', ops: 10 })).length
    const lineage = 'x'.repeat(1 + STATE_LIMIT - short)
    const whole = encodeStateBlob(blobOf(y, { lineage, ops: 10 }))
    const refused = (() => {
      try {
        return encodeStateBlob(blobOf(y, { lineage, ops: 100 }))
      }
      catch (error) {
        return error
      }
    })()

    expect([whole.length, refused instanceof StateTooLarge, (refused as StateTooLarge).size]).toEqual([STATE_LIMIT, true, STATE_LIMIT + 1])
  })
})
