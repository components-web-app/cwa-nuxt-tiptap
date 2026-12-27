import { describe, expect, test } from 'vitest'
import { meaningOf } from './answer'

const P = '/_api/component/html_contents/1'
const D = `${P}-draft-1`
const toP = { kind: 'write' as const, iri: P, published: P }
const toD = { kind: 'write' as const, iri: D, published: P }

describe('what an API answer to a save means', () => {
  test('200 is saved, with the item it names', () => {
    expect(meaningOf({ status: 200, body: { '@id': D } }, toP)).toEqual({ is: 'saved', item: { '@id': D } })
  })

  test('201 to a new row is saved', () => {
    expect(meaningOf({ status: 201, body: { '@id': '/_api/_/collaboration_states/1' } }, { ...toP, kind: 'createRow' }).is).toBe('saved')
  })

  test('412 from the published IRI whose body is a draft: a draft already exists', () => {
    expect(meaningOf({ status: 412, body: { '@id': D } }, toP).is).toBe('drafted')
  })

  test('412 from the published IRI whose body is itself, and 412 from the draft: someone else wrote it', () => {
    expect([meaningOf({ status: 412, body: { '@id': P } }, toP).is, meaningOf({ status: 412, body: { '@id': D } }, toD).is]).toEqual(['conflict', 'conflict'])
  })

  test('404 from the draft: the draft was published or deleted', () => {
    expect(meaningOf({ status: 404 }, toD).is).toBe('draftGone')
  })

  test('404 from the published IRI: the component is gone', () => {
    expect(meaningOf({ status: 404 }, toP).is).toBe('gone')
  })

  test('404 from a row: the version it belonged to went', () => {
    expect([meaningOf({ status: 404 }, { ...toD, kind: 'writeRow' }).is, meaningOf({ status: 404 }, { ...toP, kind: 'writeRow' }).is]).toEqual(['draftGone', 'conflict'])
  })

  test('401 and 403: refused', () => {
    expect([meaningOf({ status: 401 }, toP), meaningOf({ status: 403 }, toD)]).toEqual([{ is: 'refused', status: 401 }, { is: 'refused', status: 403 }])
  })

  test('409 and 422: content refused, with what the API found invalid', () => {
    expect([meaningOf({ status: 409 }, toP), meaningOf({ status: 422, body: { violations: [{ propertyPath: 'html', message: 'Too long.' }] } }, toP)]).toEqual([{ is: 'invalid', status: 409, reason: '' }, { is: 'invalid', status: 422, reason: 'html: Too long.' }])
  })

  test('a row made twice is a 422 from a row that now exists: someone else wrote it', () => {
    expect(meaningOf({ status: 422 }, { ...toP, kind: 'createRow' }).is).toBe('conflict')
  })

  test('5xx: API trouble', () => {
    expect([meaningOf({ status: 500 }, toP), meaningOf({ status: 503 }, toD)]).toEqual([{ is: 'trouble', status: 500 }, { is: 'trouble', status: 503 }])
  })

  test('no answer: lost', () => {
    expect(meaningOf({ status: 0 }, toP).is).toBe('lost')
  })

  test('421: the relay no longer holds that connection', () => {
    expect(meaningOf({ status: 421, body: { reason: 'closed' } }, toP).is).toBe('misdirected')
  })
})
