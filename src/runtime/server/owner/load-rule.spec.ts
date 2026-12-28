import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import type { Row } from '../text/state-row'
import { planLoad } from './load-rule'

const LIVE = '/_api/component/html_contents/1'
const DRAFT = '/_api/component/html_contents/2'
const hash = (html: string | null) => `#${html}`

function rowOf(more: Partial<Row> = {}): Row {
  return { iri: '/_/collaboration_states/1', version: 3, forVersion: 4, htmlHash: '#<p>Live</p>', state: '', y: Y.encodeStateAsUpdate(new Y.Doc()), gen: 0, lineage: 'l-1', term: 2, server: 's', ops: 0, ...more }
}

const item = (html: string, version: number, more: Record<string, unknown> = {}) => ({ html, _metadata: { version, ...more } })
const plan = (found: Parameters<typeof planLoad>[0]['found']) => planLoad({ found, field: 'html', hash, newLineage: () => 'l-new' })

describe('the load rule', () => {
  test('with no draft, saves go to the published version, which can be published only when the API says so', () => {
    const publishable = plan({ live: { iri: LIVE, item: item('<p>Live</p>', 4, { publishable: false }) }, liveRow: rowOf() })
    const page = plan({ live: { iri: LIVE, item: item('<p>Live</p>', 4) }, liveRow: rowOf() })

    expect([publishable.target, page.target.publishable]).toEqual([{ iri: LIVE, draft: false, publishable: true, version: 4, html: '<p>Live</p>', row: rowOf() }, false])
  })

  test('with a draft, saves go to the draft, and the published version\'s row is the other history', () => {
    const draftRow = rowOf({ iri: '/_/collaboration_states/2', forVersion: 1, htmlHash: '#<p>Draft</p>', gen: 1 })
    const found = plan({ live: { iri: LIVE, item: item('<p>Live</p>', 4, { publishable: false }) }, draft: { iri: DRAFT, item: item('<p>Draft</p>', 1, { publishable: false }) }, liveRow: rowOf(), draftRow })

    expect([found.target, found.history, found.outside]).toEqual([{ iri: DRAFT, draft: true, publishable: true, version: 1, html: '<p>Draft</p>', row: draftRow }, { load: draftRow, gen: 1 }, false])
  })

  test('a row written for another version of its component, or other HTML, runs an outside op', () => {
    const live = { iri: LIVE, item: item('<p>Live</p>', 4) }

    expect([
      plan({ live, liveRow: rowOf({ forVersion: 3 }) }).outside,
      plan({ live, liveRow: rowOf({ htmlHash: '#<p>Before</p>' }) }).outside,
      plan({ live, liveRow: rowOf() }).outside,
    ]).toEqual([true, true, false])
  })

  test('a draft with no row loads the published version\'s history, and runs an outside op only when the draft\'s HTML differs from it, whatever its version', () => {
    const live = { iri: LIVE, item: item('<p>Live</p>', 4) }
    const same = plan({ live, draft: { iri: DRAFT, item: item('<p>Live</p>', 1) }, liveRow: rowOf() })
    const other = plan({ live, draft: { iri: DRAFT, item: item('<p>Draft</p>', 4) }, liveRow: rowOf() })

    expect([same.history, same.outside, other.outside]).toEqual([{ load: rowOf(), gen: 0 }, false, true])
  })

  test('a text with no row is seeded from its HTML and runs no outside op', () => {
    const found = plan({ live: { iri: LIVE, item: item('<p>Live</p>', 4) } })

    expect([found.history, found.outside]).toEqual([{ seed: { gen: 0, lineage: 'l-new' } }, false])
  })

  test('a version whose stored row can\'t be used keeps where that row is, and is seeded from its HTML, one generation above any either version\'s row names, and runs no outside op', () => {
    const live = { iri: LIVE, item: item('<p>Live</p>', 4) }
    const unread = { iri: '/_/collaboration_states/2', version: 5, gen: 2 }
    const alone = planLoad({ found: { live, liveUnread: unread }, field: 'html', hash, newLineage: () => 'l-new', remembered: 2 })
    const drafted = plan({ live, draft: { iri: DRAFT, item: item('<p>Draft</p>', 1) }, liveRow: rowOf({ gen: 1 }), draftUnread: unread })
    const beside = plan({ live, draft: { iri: DRAFT, item: item('<p>Draft</p>', 1) }, draftRow: rowOf({ gen: 1 }), liveUnread: { ...unread, gen: 6 } })

    expect([alone.history, alone.outside, alone.target.unread, drafted.history, drafted.target.unread, beside.history, beside.target.unread]).toEqual([
      { seed: { gen: 3, lineage: 'l-new' } }, false, unread,
      { seed: { gen: 3, lineage: 'l-new' } }, unread,
      { load: rowOf({ gen: 1 }), gen: 1 }, undefined,
    ])
  })

  test('a gen a window is on counts only up to one above the newest gen Redis remembers or a usable row names', () => {
    const found = { live: { iri: LIVE, item: item('<p>Live</p>', 4) }, draft: { iri: DRAFT, item: item('<p>Draft</p>', 1) }, liveRow: rowOf({ gen: 2 }), draftUnread: { iri: '/_/collaboration_states/2', version: 5, gen: 2 } }
    const seeded = (remembered: number, present: number[]) => planLoad({ found, field: 'html', hash, newLineage: () => 'l-new', remembered, present }).history

    expect([seeded(-1, [3]), seeded(-1, [4, 9]), seeded(5, [6]), seeded(5, [7, 2 ** 31 - 1])]).toEqual([
      { seed: { gen: 4, lineage: 'l-new' } },
      { seed: { gen: 3, lineage: 'l-new' } },
      { seed: { gen: 7, lineage: 'l-new' } },
      { seed: { gen: 6, lineage: 'l-new' } },
    ])
  })

  test('the gen a row that can\'t be used names counts only up to one above the newest gen Redis remembers or a usable row names', () => {
    const live = { iri: LIVE, item: item('<p>Live</p>', 4) }
    const seeded = (gen: number, remembered: number, liveRow?: Row) => planLoad({ found: { live, draft: { iri: DRAFT, item: item('<p>Draft</p>', 1) }, liveRow, draftUnread: { iri: '/_/collaboration_states/2', version: 5, gen } }, field: 'html', hash, newLineage: () => 'l-new', remembered }).history

    expect([seeded(3, 4), seeded(5, 4), seeded(2 ** 31 - 1, 4), seeded(2 ** 31 - 1, -1, rowOf({ gen: 6 })), seeded(2 ** 31 - 1, -1)]).toEqual([
      { seed: { gen: 5, lineage: 'l-new' } },
      { seed: { gen: 6, lineage: 'l-new' } },
      { seed: { gen: 6, lineage: 'l-new' } },
      { seed: { gen: 8, lineage: 'l-new' } },
      { seed: { gen: 1, lineage: 'l-new' } },
    ])
  })

  test('a load that can\'t open its row\'s own room opens one above every gen Redis remembers and every usable row names', () => {
    const found = { live: { iri: LIVE, item: item('<p>Live</p>', 4) }, draft: { iri: DRAFT, item: item('<p>Draft</p>', 1) }, liveRow: rowOf({ gen: 2 }), draftRow: rowOf({ gen: 1, lineage: 'l-2' }) }
    const loaded = (remembered: number) => planLoad({ found, field: 'html', hash, newLineage: () => 'l-new', remembered }).history

    expect([loaded(5), loaded(1)]).toEqual([{ load: found.draftRow, gen: 6 }, { load: found.draftRow, gen: 3 }])
  })

  test('a field with no HTML is stored as none', () => {
    expect(plan({ live: { iri: LIVE, item: { _metadata: { version: 1 } } } }).target.html).toBeNull()
  })
})
