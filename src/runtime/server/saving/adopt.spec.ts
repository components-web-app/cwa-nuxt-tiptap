import { describe, expect, test } from 'vitest'
import type { Row } from '../text/state-row'
import { adopts, tookOurWords } from './adopt'

const D = '/_api/component/html_contents/1-draft-1'
const hash = (html: string | null) => `#${html}`
const row = (more: Partial<Row> = {}) => ({ lineage: 'ours', htmlHash: '#<p>A</p>', forVersion: 3, ...more }) as Row
const draft = (more: { html?: string, row?: Row | undefined } = {}) => ({ gone: false as const, iri: D, draft: true, version: 3, html: '<p>A</p>', row: row(), item: {}, ...more })
const room = { savedHtml: '<p>A</p>', lineage: 'ours' }

describe('the adopt rule', () => {
  test('a draft holding our last saved HTML with no row is adopted', () => {
    expect(adopts(draft({ row: undefined }), room, hash)).toBe(true)
  })

  test('a draft holding our last saved HTML, with our lineage\'s row written for it, is adopted', () => {
    expect(adopts(draft(), room, hash)).toBe(true)
  })

  test('a draft of other HTML is never adopted', () => {
    expect(adopts(draft({ html: '<p>B</p>', row: row({ htmlHash: '#<p>B</p>' }) }), room, hash)).toBe(false)
  })

  test('a draft whose row is of another lineage is never adopted', () => {
    expect(adopts(draft({ row: row({ lineage: 'theirs' }) }), room, hash)).toBe(false)
  })

  test('a draft whose row was written for another version or other HTML is never adopted', () => {
    expect([adopts(draft({ row: row({ forVersion: 2 }) }), room, hash), adopts(draft({ row: row({ htmlHash: '#<p>B</p>' }) }), room, hash)]).toEqual([false, false])
  })
})

describe('a publish that took our words', () => {
  test('a live version holding our last saved HTML took them, whatever its older row says', () => {
    expect(tookOurWords({ gone: false, iri: '/p', draft: false, version: 4, html: '<p>A</p>', row: row({ forVersion: 1, htmlHash: '#old' }), item: {} }, room)).toBe(true)
  })

  test('a live version of other HTML did not', () => {
    expect(tookOurWords({ gone: false, iri: '/p', draft: false, version: 4, html: '<p>B</p>', row: undefined, item: {} }, room)).toBe(false)
  })

  test('a draft is never a publish', () => {
    expect(tookOurWords(draft(), room)).toBe(false)
  })
})
