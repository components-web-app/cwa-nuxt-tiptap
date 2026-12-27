import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import type { Row } from '../text/state-row'
import { lineageFor } from './lineage'

function rowOf(more: Partial<Row> = {}): Row {
  const doc = new Y.Doc()
  doc.getText('default').insert(0, 'Hello')
  return { iri: '/_api/_/collaboration_states/1', version: 3, forVersion: 2, htmlHash: 'h', state: '', y: Y.encodeStateAsUpdate(doc), gen: 0, lineage: 'l-1', term: 4, server: 'server-a', ops: 2, authors: { users: [], ids: [] }, ...more }
}

const fresh = () => 'l-new'

describe('the history a text\'s room is loaded from', () => {
  test('is the target\'s row, when it can be used', () => {
    const target = rowOf({ gen: 2 })

    expect([
      lineageFor({ target, other: rowOf({ gen: 1 }), newLineage: fresh }),
      lineageFor({ target, other: rowOf({ gen: 2 }), newLineage: fresh }),
    ]).toEqual([{ load: target, gen: 2 }, { load: target, gen: 2 }])
  })

  test('is the other version\'s row when the target has none, so the room keeps its history and the target\'s text comes in as an edit', () => {
    const other = rowOf({ gen: 1 })

    expect(lineageFor({ target: undefined, other, newLineage: fresh })).toEqual({ load: other, gen: 1 })
  })

  test('with no row it can use, is seeded from the HTML one generation above any the rows name, so it never shares a room with an older history', () => {
    expect([
      lineageFor({ target: undefined, other: undefined, newLineage: fresh }),
      lineageFor({ target: undefined, other: undefined, gens: [3, 1], newLineage: fresh }),
    ]).toEqual([{ seed: { gen: 0, lineage: 'l-new' } }, { seed: { gen: 4, lineage: 'l-new' } }])
  })

  test('of a target whose stored row can\'t be used, is seeded from the HTML, even beside the other version\'s row, one generation above any the rows name', () => {
    expect([
      lineageFor({ target: undefined, unread: true, other: rowOf({ gen: 1 }), gens: [5, 1], newLineage: fresh }),
      lineageFor({ target: undefined, unread: true, other: undefined, newLineage: fresh }),
    ]).toEqual([{ seed: { gen: 6, lineage: 'l-new' } }, { seed: { gen: 0, lineage: 'l-new' } }])
  })

  test('of another lineage than the other version\'s row, is loaded one generation above both, so a window holding the other history never merges into it', () => {
    const target = rowOf({ gen: 2, lineage: 'l-2' })

    expect([
      lineageFor({ target, other: rowOf({ gen: 2, lineage: 'l-1' }), newLineage: fresh }),
      lineageFor({ target, other: rowOf({ gen: 3, lineage: 'l-1' }), newLineage: fresh }),
      lineageFor({ target, other: rowOf({ gen: 0, lineage: 'l-1' }), newLineage: fresh }),
    ]).toEqual([{ load: target, gen: 3 }, { load: target, gen: 4 }, { load: target, gen: 2 }])
  })

  test.each([
    ['seeded above a gen of 2^31 - 1', { target: undefined, other: undefined, gens: [2 ** 31 - 1] }],
    ['loaded above the other version\'s row on 2^31 - 1', { target: rowOf({ gen: 5, lineage: 'l-2' }), other: rowOf({ gen: 2 ** 31 - 1 }) }],
    ['loaded from a row on 2^31', { target: rowOf({ gen: 2 ** 31 }), other: undefined }],
  ])('%s, is never chosen', (_, given) => {
    expect(() => lineageFor({ ...given, newLineage: fresh })).toThrow()
  })

  test('on 2^31 - 1, is chosen', () => {
    const target = rowOf({ gen: 2 ** 31 - 1 })

    expect([
      lineageFor({ target: undefined, other: undefined, gens: [2 ** 31 - 2], newLineage: fresh }),
      lineageFor({ target, other: undefined, newLineage: fresh }),
    ]).toEqual([{ seed: { gen: 2 ** 31 - 1, lineage: 'l-new' } }, { load: target, gen: 2 ** 31 - 1 }])
  })
})
