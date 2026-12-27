import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import type { Row } from '../text/state-row'
import { COMPACT_BYTES, lineageFor } from './lineage'

function rowOf(more: Partial<Row> = {}): Row {
  const doc = new Y.Doc()
  doc.getText('default').insert(0, 'Hello')
  return { iri: '/_api/_/collaboration_states/1', version: 3, forVersion: 2, htmlHash: 'h', state: '', y: Y.encodeStateAsUpdate(doc), gen: 0, lineage: 'l-1', term: 4, server: 'server-a', ops: 2, ...more }
}

const fresh = () => 'l-new'

describe('the history a text\'s room is loaded from', () => {
  test('is the target\'s row, when it can be used', () => {
    const target = rowOf({ gen: 2 })

    expect(lineageFor({ target, other: rowOf({ lineage: 'l-0' }), present: true, newLineage: fresh })).toEqual({ load: target })
  })

  test('is the other version\'s row when the target has none, so the room keeps its history and the target\'s text comes in as an edit', () => {
    const other = rowOf({ gen: 1 })

    expect(lineageFor({ target: undefined, other, present: true, newLineage: fresh })).toEqual({ load: other })
  })

  test('with no row it can use, is seeded from the HTML one generation above any the rows name, so it never shares a room with an older history', () => {
    expect([
      lineageFor({ target: undefined, other: undefined, present: true, newLineage: fresh }),
      lineageFor({ target: undefined, other: undefined, gens: [3, 1], present: true, newLineage: fresh }),
    ]).toEqual([{ seed: { gen: 0, lineage: 'l-new' } }, { seed: { gen: 4, lineage: 'l-new' } }])
  })

  test('over 1 MB with nobody connected on any server, is rebuilt from the HTML under the next generation and a new lineage', () => {
    const big = rowOf({ gen: 2, y: new Uint8Array(COMPACT_BYTES + 1) })

    expect(lineageFor({ target: big, other: undefined, present: false, newLineage: fresh })).toEqual({ seed: { gen: 3, lineage: 'l-new' } })
  })

  test('over 1 MB while anyone is connected, is loaded as it is', () => {
    const big = rowOf({ gen: 2, y: new Uint8Array(COMPACT_BYTES + 1) })

    expect(lineageFor({ target: big, other: undefined, present: true, newLineage: fresh })).toEqual({ load: big })
  })
})
