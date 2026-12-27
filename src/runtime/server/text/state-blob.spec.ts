import { createHmac } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createStateBlobs, pruneAuthors, STATE_LIMIT, StateTooLarge } from './state-blob'
import type { Authors, StateBlob } from './state-blob'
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

const AUTHORS: Authors = { users: ['/_api/users/alice', '/_api/users/bob'], ids: [[7, 0], [4_294_967_295, 1], [0, 0]] }

const blobOf = (y: Uint8Array, more: Partial<StateBlob> = {}): StateBlob => ({ y, gen: 0, lineage: 'l-1', term: 9, server: 'server-a', ops: 4, authors: { users: [], ids: [] }, ...more })

const FIELDS = { y: 'AAA=', gen: 0, lineage: 'l', term: 1, server: 's', ops: 0, authors: { users: [], ids: [] } }

function signed(fields: Record<string, unknown>, secret = TEST_SECRET) {
  return JSON.stringify({ ...fields, signature: createHmac('sha256', secret).update(JSON.stringify({ ...TEXT, htmlHash: HASH, ...fields })).digest('base64url') })
}

describe('the blob a version\'s row holds in its state', () => {
  test('holds the Yjs state, its generation and lineage, the term and the server that wrote it, the op count and the editor IDs\' authors, and reads back as them', () => {
    const blob = blobOf(update('Hello'), { gen: 2, authors: AUTHORS })

    expect(decode(encode(blob))).toEqual(blob)
  })

  test('holds nothing else beside its signature, so nothing in it can lock a text', () => {
    expect(Object.keys(JSON.parse(encode(blobOf(update('A'))))).sort()).toEqual(['authors', 'gen', 'lineage', 'ops', 'server', 'signature', 'term', 'y'])
  })

  test('is signed with an HMAC-SHA256 of everything else in it, its text\'s site, published IRI and field, and the hash of the HTML its row names, under the site\'s secret', () => {
    const state = encode(blobOf(update('A'), { authors: AUTHORS }))
    const { signature, ...rest } = JSON.parse(state)

    expect(state).toBe(signed(rest))
  })

  test('signed under the same secret by another server, reads back', () => {
    const blob = blobOf(update('Hello'), { authors: AUTHORS })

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
    ['authors', { users: ['/_api/users/bob', '/_api/users/alice'], ids: AUTHORS.ids }],
  ])('with its %s changed after it was signed, reads as no blob', (field, value) => {
    const state = JSON.parse(encode(blobOf(update('Hello'), { authors: AUTHORS })))
    const changed = JSON.parse(encode(blobOf(update('Hello'), { authors: AUTHORS, [field]: value })))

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
    ['no authors', signed({ ...FIELDS, authors: undefined })],
    ['authors with no users', signed({ ...FIELDS, authors: { ids: [] } })],
    ['authors with no IDs', signed({ ...FIELDS, authors: { users: [] } })],
    ['a user that is not text', signed({ ...FIELDS, authors: { users: [1], ids: [] } })],
    ['an empty user', signed({ ...FIELDS, authors: { users: [''], ids: [] } })],
    ['a user named twice', signed({ ...FIELDS, authors: { users: ['/u/1', '/u/1'], ids: [] } })],
    ['an ID that is not a pair', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [[7]] } })],
    ['an ID of three', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [[7, 0, 0]] } })],
    ['an ID that is not a list', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [{ 0: 7, 1: 0 }] } })],
    ['a negative client ID', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [[-1, 0]] } })],
    ['a client ID past 32 bits', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [[4_294_967_296, 0]] } })],
    ['a client ID that is not whole', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [[1.5, 0]] } })],
    ['a client ID named twice', signed({ ...FIELDS, authors: { users: ['/u/1', '/u/2'], ids: [[7, 0], [7, 1]] } })],
    ['a user index past the users', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [[7, 1]] } })],
    ['a negative user index', signed({ ...FIELDS, authors: { users: ['/u/1'], ids: [[7, -1]] } })],
    ['a user index that is not whole', signed({ ...FIELDS, authors: { users: ['/u/1', '/u/2'], ids: [[7, 0.5]] } })],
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

describe('the authors a blob holds', () => {
  test('pruned to a doc\'s state vector, keep only its clients, and each user still named once, in order', () => {
    const authors: Authors = { users: ['/u/alice', '/u/bob', '/u/carol'], ids: [[1, 0], [2, 1], [3, 2], [4, 2]] }

    expect(pruneAuthors(authors, new Map([[4, 9], [1, 3], [5, 1]]))).toEqual({ users: ['/u/alice', '/u/carol'], ids: [[1, 0], [4, 1]] })
  })

  test('pruned to an empty state vector, hold nobody', () => {
    expect(pruneAuthors(AUTHORS, new Map())).toEqual({ users: [], ids: [] })
  })
})
