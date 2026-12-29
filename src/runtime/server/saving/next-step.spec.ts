import { describe, expect, test } from 'vitest'
import type { Row } from '../text/state-row'
import type { Fresh, Target } from '../owner/core'
import { judge, stepOf } from './next-step'

const P = '/_api/component/html_contents/1'
const D = `${P}-draft-1`
const hash = (html: string | null) => `#${html}`
const row = (more: Partial<Row> = {}) => ({ iri: '/_api/_/collaboration_states/1', version: 2, lineage: 'ours', term: 1, state: 'old', htmlHash: '#<p>A</p>', forVersion: 3, ...more }) as Row
const target: Target = { iri: D, draft: true, publishable: true, version: 3, html: '<p>A</p>', row: row() }
const fresh = (more: Partial<Extract<Fresh, { gone: false }>> = {}): Fresh => ({ gone: false, iri: D, draft: true, version: 3, html: '<p>A</p>', row: row(), item: {}, ...more })
const context = { target, savedHtml: '<p>A</p>', lineage: 'ours', term: 1, hash }

describe('the one step each meaning leads to', () => {
  test.each([
    [{ is: 'saved', item: {} }, { kind: 'landed' }],
    [{ is: 'drafted' }, { kind: 'reread', iri: P, judge: 'conflict' }],
    [{ is: 'conflict' }, { kind: 'reread', iri: D, judge: 'conflict' }],
    [{ is: 'draftGone' }, { kind: 'reread', iri: P, judge: 'draftGone' }],
    [{ is: 'gone' }, { kind: 'gone' }],
    [{ is: 'refused', status: 401 }, { kind: 'refuse', status: 401 }],
    [{ is: 'invalid', status: 422, reason: 'r' }, { kind: 'fail', status: 422, reason: 'r' }],
    [{ is: 'trouble', status: 503 }, { kind: 'later', status: 503 }],
    [{ is: 'misdirected' }, { kind: 'unsaved' }],
  ] as const)('%o leads to %o', (meaning, step) => {
    expect(stepOf(meaning, { iri: D, published: P })).toEqual(step)
  })
})

describe('what a re-read decides', () => {
  test('a gone version is gone', () => {
    expect(judge('conflict', { gone: true }, context)).toEqual({ is: 'gone' })
  })

  test('a row of a higher term stops the save', () => {
    expect(judge('conflict', fresh({ row: row({ term: 2 }) }), context)).toEqual({ is: 'higher', row: row({ term: 2 }) })
  })

  test('a version the adopt rule holds for is adopted as the target', () => {
    expect(judge('conflict', fresh({ version: 3, row: row({ version: 5 }) }), context)).toEqual({ is: 'adopt', target: { ...target, row: row({ version: 5 }) } })
  })

  test.each([['conflict', fresh({ version: 4, row: undefined })], ['draftGone', fresh({ iri: P, draft: false, version: 4, row: undefined })]] as const)('after a %s, a version back at our last saved HTML is a write from outside once the room took in a newer stored text', (kind, back) => {
    expect(judge(kind, back, { ...context, target: { ...target, html: '<p>A newer</p>' } })).toEqual({ is: 'outside', fresh: back })
  })

  test('anything else is a write from outside', () => {
    const theirs = fresh({ html: '<p>Theirs</p>', version: 4 })
    expect(judge('conflict', theirs, context)).toEqual({ is: 'outside', fresh: theirs })
  })

  test('after the draft went, a live version holding our last saved HTML becomes the target', () => {
    const live = fresh({ iri: P, draft: false, version: 4, row: row({ forVersion: 1, htmlHash: '#old' }) })
    expect(judge('draftGone', live, context)).toEqual({ is: 'adopt', target: { iri: P, draft: false, publishable: true, version: 4, html: '<p>A</p>', row: row({ forVersion: 1, htmlHash: '#old' }) } })
  })

  test('after the draft went, a live version of other HTML is a write from outside', () => {
    expect(judge('draftGone', fresh({ iri: P, draft: false, version: 4, html: '<p>B</p>' }), context).is).toBe('outside')
  })
})
