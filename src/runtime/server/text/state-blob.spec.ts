import { createHmac } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createStateBlobs, STATE_LIMIT, StateTooLarge } from './state-blob'
import type { StateBlob } from './state-blob'
import { TEST_SECRET } from '../../../../test/utils/signed-blobs'

function update(text: string) {
  const doc = new Y.Doc()
  doc.getText('default').insert(0, text)
  return Y.encodeStateAsUpdate(doc)
}

const TEXT = { site: 'example.com', iri: '/_api/component/html_contents/1', field: 'html' }
const HASH = 'hash-of-the-html'
const blobs = createStateBlobs(TEST_SECRET).of(TEXT)
const encode = (blob: StateBlob) => blobs.encode(blob, HASH)
const decode = (state: string | null | undefined) => blobs.decode(state, HASH)

const blobOf = (y: Uint8Array, more: Partial<StateBlob> = {}): StateBlob => ({ y, gen: 0, lineage: 'l-1', term: 9, server: 'server-a', ops: 4, ...more })

const DELETES = [{ ops: 2, opId: 'op-2', notice: 'Deleted by Ann', saved: Y.encodeStateVector(new Map([[5, 3]])), removed: Y.encodeSnapshot(Y.emptySnapshot) }, { ops: 4, opId: 'op-4', undone: true as const }]

const FIELDS = { y: 'AAA=', gen: 0, lineage: 'l', term: 1, server: 's', ops: 0 }

const hmac = (fields: Record<string, unknown>, secret = TEST_SECRET) => createHmac('sha256', secret).update(JSON.stringify({ ...TEXT, htmlHash: HASH, ...fields })).digest('base64url')

function signed(fields: Record<string, unknown>, secret = TEST_SECRET) {
  return JSON.stringify({ ...fields, signature: hmac(fields, secret) })
}

function signedWithDeletes({ deletes, ran, ...fields }: Record<string, unknown>) {
  return JSON.stringify({ ...fields, deletes, ran, signature: hmac(fields), ...(deletes !== undefined && { deletesSignature: hmac({ ...fields, deletes }) }), ...(ran !== undefined && { ranSignature: hmac({ ...fields, ran }) }) })
}

describe('the blob a version\'s row holds in its state', () => {
  test('holds the Yjs state, its generation and lineage, the term and the server that wrote it and the op count, and reads back as them', () => {
    const blob = blobOf(update('Hello'), { gen: 2 })

    expect(decode(encode(blob))).toEqual(blob)
  })

  test('holds the Deletes its text\'s owner last ran, with their op counts, notices and the state their saves held, and reads them back', () => {
    const blob = blobOf(update('Hello'), { deletes: DELETES })

    expect(decode(encode(blob))).toEqual(blob)
  })

  test('holds what the last ops removed and the state their saves held, alone or beside Deletes, reads them back, and reads as no blob once they change', () => {
    const ran = [{ ops: 3, saved: Y.encodeStateVector(new Map([[5, 3]])), removed: Y.encodeSnapshot(Y.emptySnapshot) }]
    const alone = blobOf(update('Hello'), { ran })
    const both = blobOf(update('Hello'), { deletes: DELETES, ran })
    const state = JSON.parse(encode(alone))

    expect([decode(encode(alone)), decode(encode(both)), decode(JSON.stringify({ ...state, ran: [{ ...state.ran[0], ops: 4 }] })), decode(JSON.stringify({ ...state, ran: [{ ops: 3, saved: 'AA==' }] }))]).toEqual([alone, both, undefined, undefined])
  })

  test('with Deletes and ops\' records, signs its Deletes as a server from before the records were kept does, and the records apart, so that server reads its Deletes', () => {
    const ran = [{ ops: 3, saved: Y.encodeStateVector(new Map([[5, 3]])), removed: Y.encodeSnapshot(Y.emptySnapshot) }]
    const { signature, deletesSignature, ranSignature, ran: records, ...rest } = JSON.parse(encode(blobOf(update('A'), { deletes: DELETES, ran })))
    const { deletes, ...base } = rest

    expect([deletes.length, records.length, signature, deletesSignature, ranSignature]).toEqual([2, 1, hmac(base), hmac(rest), hmac({ ...base, ran: records })])
  })

  test('with ops\' records but no signature over them, as after a server from before they were kept, reads back without them', () => {
    const ran = [{ ops: 3, saved: Y.encodeStateVector(new Map([[5, 3]])), removed: Y.encodeSnapshot(Y.emptySnapshot) }]
    const blob = blobOf(update('Hello'), { deletes: DELETES })
    const { ranSignature: _, ...unsigned } = JSON.parse(encode({ ...blob, ran }))

    expect(decode(JSON.stringify(unsigned))).toEqual(blob)
  })

  test('with no Deletes, holds no field for them and is signed as a blob from before they were kept, which reads back as one', () => {
    const y = update('A')

    expect([encode(blobOf(y, { deletes: [] })), decode(signed(FIELDS))]).toEqual([encode(blobOf(y)), { ...FIELDS, y: new Uint8Array([0, 0]) }])
  })

  test('with Deletes, is still signed over everything else as a blob from before they were kept, so an older server reads it without them', () => {
    const { signature, deletes, deletesSignature, ...rest } = JSON.parse(encode(blobOf(update('A'), { deletes: DELETES })))

    expect([signature, deletes.length, typeof deletesSignature]).toEqual([hmac(rest), 2, 'string'])
  })

  test('with its Deletes changed after it was signed, reads as no blob', () => {
    const state = JSON.parse(encode(blobOf(update('Hello'), { deletes: DELETES })))

    expect(decode(JSON.stringify({ ...state, deletes: [{ ops: 9, opId: 'op-9' }] }))).toBeUndefined()
  })

  test('a blob of the form these tests build with Deletes reads back, so each refusal below is for its one fault', () => {
    expect(decode(signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1', saved: 'AQI=', removed: 'AwQ=' }, { ops: 2, opId: 'op-2', undone: true }], ran: [{ ops: 3, saved: 'AQI=', removed: 'AwQ=' }] }))).toEqual({ ...FIELDS, y: new Uint8Array([0, 0]), deletes: [{ ops: 1, opId: 'op-1', saved: new Uint8Array([1, 2]), removed: new Uint8Array([3, 4]) }, { ops: 2, opId: 'op-2', undone: true }], ran: [{ ops: 3, saved: new Uint8Array([1, 2]), removed: new Uint8Array([3, 4]) }] })
  })

  test('holds nothing else beside its signature, so nothing in it can lock a text', () => {
    expect(Object.keys(JSON.parse(encode(blobOf(update('A'))))).sort()).toEqual(['gen', 'lineage', 'ops', 'server', 'signature', 'term', 'y'])
  })

  test('is signed with an HMAC-SHA256 of everything else in it, its text\'s site, published IRI and field, and the hash of the HTML its row names, under the site\'s secret', () => {
    const state = encode(blobOf(update('A')))
    const { signature, ...rest } = JSON.parse(state)

    expect(state).toBe(signed(rest))
  })

  test('signed under the same secret by another server, reads back', () => {
    const blob = blobOf(update('Hello'))

    expect(createStateBlobs(TEST_SECRET).of({ ...TEXT }).decode(encode(blob), HASH)).toEqual(blob)
  })

  test('signed under another secret, reads as no blob', () => {
    const blob = blobOf(update('Hello'))

    expect(createStateBlobs('another secret, of at least 32 characters').of(TEXT).decode(encode(blob), HASH)).toBeUndefined()
  })

  test.each([
    ['site', { ...TEXT, site: 'other.example.com' }],
    ['published IRI', { ...TEXT, iri: '/_api/component/html_contents/2' }],
    ['field', { ...TEXT, field: 'summary' }],
  ])('signed for a text of another %s, reads as no blob', (_name, text) => {
    expect(createStateBlobs(TEST_SECRET).of(text).decode(encode(blobOf(update('Hello'))), HASH)).toBeUndefined()
  })

  test('signed beside the hash of other HTML, reads as no blob', () => {
    expect(blobs.decode(encode(blobOf(update('Hello'))), 'hash-of-other-html')).toBeUndefined()
  })

  test.each([
    ['y', update('Changed')],
    ['gen', 1],
    ['lineage', 'l-2'],
    ['term', 10],
    ['server', 'server-b'],
    ['ops', 5],
    ['deletes', [{ ops: 9, opId: 'op-9' }]],
  ])('with its %s changed after it was signed, reads as no blob', (field, value) => {
    const state = JSON.parse(encode(blobOf(update('Hello'))))
    const changed = JSON.parse(encode(blobOf(update('Hello'), { [field]: value })))

    expect(decode(JSON.stringify({ ...state, [field]: changed[field] }))).toBeUndefined()
  })

  test.each([
    ['no signature', JSON.stringify(FIELDS)],
    ['a signature that is not text', JSON.stringify({ ...FIELDS, signature: 1 })],
    ['a signature cut short', signed(FIELDS).replace(/.{2}"\}$/, '"}')],
    ['a signature with more after it', signed(FIELDS).replace(/"\}$/, 'AA"}')],
  ])('a blob with %s reads as no blob', (_reason, state) => {
    expect(decode(state)).toBeUndefined()
  })

  test('a signed blob of the form these tests build reads back, so each refusal below is for its one fault', () => {
    expect(decode(signed(FIELDS))).toEqual({ ...FIELDS, y: new Uint8Array([0, 0]) })
  })

  test.each([
    ['no state', undefined],
    ['an empty state', ''],
    ['text that is not JSON', 'AQID'],
    ['a blob of a version\'s room, with an epoch and no lineage', signed({ y: 'AAA=', epoch: 0, term: 1 })],
    ['a state that is not base64', signed({ ...FIELDS, y: 'not base64!' })],
    ['a generation that is text', signed({ ...FIELDS, gen: '0' })],
    ['an empty lineage', signed({ ...FIELDS, lineage: '' })],
    ['no server', signed({ ...FIELDS, server: undefined })],
    ['a negative term', signed({ ...FIELDS, term: -1 })],
    ['an op count that is not whole', signed({ ...FIELDS, ops: 1.5 })],
    ['ops\' records that are not a list', signedWithDeletes({ ...FIELDS, ran: { ops: 1, saved: 'AQI=', removed: 'AwQ=' } })],
    ['an op\'s record whose op count is text', signedWithDeletes({ ...FIELDS, ran: [{ ops: '1', saved: 'AQI=', removed: 'AwQ=' }] })],
    ['an op\'s record whose saved state is not base64', signedWithDeletes({ ...FIELDS, ran: [{ ops: 1, saved: 'not base64!', removed: 'AwQ=' }] })],
    ['an op\'s record whose removed words are not base64', signedWithDeletes({ ...FIELDS, ran: [{ ops: 1, saved: 'AQI=', removed: 'not base64!' }] })],
    ['Deletes that are not a list', signedWithDeletes({ ...FIELDS, deletes: { ops: 1, opId: 'op-1' } })],
    ['a Delete with no op ID', signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1 }] })],
    ['a Delete whose op count is text', signedWithDeletes({ ...FIELDS, deletes: [{ ops: '1', opId: 'op-1' }] })],
    ['a Delete whose notice is not text', signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1', notice: 2 }] })],
    ['a Delete whose saved state is not text', signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1', saved: 2 }] })],
    ['a Delete whose saved state is not base64', signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1', saved: 'not base64!' }] })],
    ['a Delete whose removed words are not text', signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1', removed: 2 }] })],
    ['a Delete whose removed words are not base64', signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1', removed: 'not base64!' }] })],
    ['a Delete undone with anything but true', signedWithDeletes({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1', undone: 'yes' }] })],
    ['Deletes signed only as a blob from before they were kept', signed({ ...FIELDS, deletes: [{ ops: 1, opId: 'op-1' }] })],
  ])('%s reads as no blob', (_reason, state) => {
    expect(decode(state)).toBeUndefined()
  })

  test('a blob of exactly 8 MB is written, and one a character longer is refused before the API sees it, naming its size', () => {
    const y = new Uint8Array(6_291_000)
    const short = encode(blobOf(y, { lineage: 'x', ops: 10 })).length
    const lineage = 'x'.repeat(1 + STATE_LIMIT - short)
    const whole = encode(blobOf(y, { lineage, ops: 10 }))
    const refused = (() => {
      try {
        return encode(blobOf(y, { lineage, ops: 100 }))
      }
      catch (error) {
        return error
      }
    })()

    expect([whole.length, refused instanceof StateTooLarge, (refused as StateTooLarge).size]).toEqual([STATE_LIMIT, true, STATE_LIMIT + 1])
  })
})
