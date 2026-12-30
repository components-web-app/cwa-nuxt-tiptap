import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { blobs, TEST_TEXT } from '../../../../test/utils/signed-blobs'
import type { Answer, OwnerRequest } from '../linking/relay-write'
import { createApiWrites } from '../saving/api-writes'
import { guardsOf } from './term'
import { createReads, ReadFailed } from './reads'
import { createStateBlobs } from '../text/state-blob'
import type { Row } from '../text/state-row'

const LIVE = '/_api/component/html_contents/1'
const DRAFT = '/_api/component/html_contents/2'
const ROW = '/_/collaboration_states/9'
const y = Y.encodeStateAsUpdate(new Y.Doc())
const blob = { y, gen: 1, lineage: 'l-1', term: 3, server: 's', ops: 2 }
const stored = (version = 4) => ({ '@id': ROW, 'state': blobs.encode(blob, 'h'), 'htmlHash': 'h', 'forVersion': 1, '_metadata': { version } })

function api(answer: (request: OwnerRequest) => Answer) {
  const sent: OwnerRequest[] = []
  const request = async (request: OwnerRequest) => {
    sent.push(request)
    return answer(request)
  }
  const writes = createApiWrites({ term: guardsOf(() => true), send: request, readers: () => [{ server: 's', conn: 'c' }], same: (one, other) => one === other })
  const reads = createReads({ field: 'html', live: LIVE, blobs, request, write: writes.write })
  return { reads, sent }
}

const items: Record<string, Record<string, unknown>> = {
  [LIVE]: { '@id': LIVE, 'html': '<p>Live</p>', 'draftResource': DRAFT, '_metadata': { version: 7 } },
  [DRAFT]: { '@id': DRAFT, 'html': '<p>Draft</p>', '_metadata': { version: 1 } },
}

const versionOf = (written: Row | string) => typeof written === 'string' ? written : written.version

const answers = (request: OwnerRequest, row: unknown = stored()): Answer => request.kind === 'rows'
  ? { status: 200, body: { member: request.iri === DRAFT ? [row] : [] } }
  : { status: 200, body: items[request.iri] }

describe('the owner\'s reads', () => {
  test('the published version is read as published, since an admin\'s read of it gives the draft', async () => {
    const { reads, sent } = api(answers)
    await reads.fresh(LIVE)
    await reads.fresh(DRAFT)

    expect(sent.filter(({ kind }) => kind === 'read').map(({ iri, published }) => [iri, !!published])).toEqual([[LIVE, true], [DRAFT, false]])
  })

  test('fresh gives the version, its stored HTML, its row and the item, and says whether it is the draft', async () => {
    const { reads } = api(answers)
    const live = await reads.fresh(LIVE)
    const draft = await reads.fresh(DRAFT)

    expect([live, draft]).toMatchObject([
      { gone: false, iri: LIVE, draft: false, version: 7, html: '<p>Live</p>', row: undefined, item: items[LIVE] },
      { gone: false, iri: DRAFT, draft: true, version: 1, html: '<p>Draft</p>', row: { iri: ROW, version: 4, gen: 1 } },
    ])
  })

  test('fresh gives where a stored row is and the generation it names, when its state can\'t be used, and no row', async () => {
    const other = createStateBlobs('another secret, of at least 32 characters')
    const { reads } = api(request => request.kind === 'rows' ? { status: 200, body: { member: [{ ...stored(), state: other.of(TEST_TEXT).encode({ ...blob, gen: 2 }, 'h') }] } } : answers(request))
    const fresh = await reads.fresh(DRAFT)
    const usable = await api(answers).reads.fresh(DRAFT)

    expect([fresh, usable]).toMatchObject([{ row: undefined, unread: { iri: ROW, version: 4, gen: 2 } }, { row: { iri: ROW }, unread: undefined }])
  })

  test('a component the API no longer has is gone', async () => {
    const { reads } = api(request => request.kind === 'read' ? { status: 404 } : answers(request))

    expect(await reads.fresh(DRAFT)).toEqual({ gone: true })
  })

  test('a component the API no longer has is gone, even when its rows can\'t be read', async () => {
    const { reads } = api(() => ({ status: 404 }))

    expect(await reads.fresh(DRAFT)).toEqual({ gone: true })
  })

  test('a read that fails, of the item or its row, rejects rather than answering with nothing', async () => {
    const item = api(request => request.kind === 'read' ? { status: 503 } : answers(request))
    const rows = api(request => request.kind === 'rows' ? { status: 0 } : answers(request))

    await expect(item.reads.fresh(LIVE)).rejects.toBeInstanceOf(ReadFailed)
    await expect(rows.reads.fresh(LIVE)).rejects.toBeInstanceOf(ReadFailed)
  })

  test('a field with no HTML is stored as none', async () => {
    const { reads } = api(request => request.kind === 'read' ? { status: 200, body: { '@id': DRAFT, '_metadata': { version: 1 } } } : answers(request))

    expect(await reads.fresh(DRAFT)).toMatchObject({ html: null })
  })

  test('every read is marked as background, so it never counts as someone\'s activity', async () => {
    const { reads, sent } = api(answers)
    await reads.fresh(DRAFT)

    expect(sent.every(({ background }) => background)).toBe(true)
  })

  test('a row is written over the one held with If-Match on its version, for the target\'s version and the hash of its HTML', async () => {
    const { reads, sent } = api(request => ({ status: 200, body: { ...stored(5), state: request.body!.state, htmlHash: request.body!.htmlHash } }))
    const row = await reads.writeRow({ iri: DRAFT, version: 1, row: { iri: ROW, version: 4 } }, blob, 'hash')

    expect([sent[0]!.kind, sent[0]!.row, sent[0]!.ifMatch, sent[0]!.body!.htmlHash, sent[0]!.body!.forVersion, blobs.decode(sent[0]!.body!.state as string, 'hash')?.gen, versionOf(row)]).toEqual(['writeRow', ROW, '"4"', 'hash', 1, 1, 5])
  })

  test('a target with no row has one created, and a refused write gives no row, even when the API answers with the row it holds', async () => {
    const created = api(request => ({ status: 201, body: { ...stored(1), state: request.body!.state, htmlHash: request.body!.htmlHash } }))
    const made = await created.reads.writeRow({ iri: DRAFT, version: 1, row: undefined }, blob, 'hash')
    const refused = api(() => ({ status: 412, body: stored(6) }))

    expect([created.sent[0]!.kind, created.sent[0]!.iri, versionOf(made), await refused.reads.writeRow({ iri: DRAFT, version: 1, row: { iri: ROW, version: 4 } }, blob, 'hash')]).toEqual(['createRow', DRAFT, 1, 'refused'])
  })

  test('a row write whose answer never came is read back, and has landed when the row holds what was sent', async () => {
    let held = stored(4)
    const { reads, sent } = api((request) => {
      if (request.kind !== 'writeRow') {
        return answers(request, held)
      }
      held = { ...stored(5), state: request.body!.state as string, htmlHash: 'hash' }
      return { status: 0 }
    })
    const row = await reads.writeRow({ iri: DRAFT, version: 1, row: { iri: ROW, version: 4 } }, blob, 'hash')

    expect([versionOf(row), sent.filter(({ kind }) => kind === 'writeRow').length]).toEqual([5, 1])
  })

  test('a row write whose answer never came and that the row doesn\'t hold is sent again over the same version, so it can never land after it was given up', async () => {
    const { reads, sent } = api((request) => {
      if (request.kind === 'rows') {
        return { status: 200, body: { member: [stored(4)] } }
      }
      return sent.filter(({ kind }) => kind === 'writeRow').length > 1 ? { status: 200, body: { ...stored(5), state: request.body!.state, htmlHash: 'hash' } } : { status: 0 }
    })
    const row = await reads.writeRow({ iri: DRAFT, version: 1, row: { iri: ROW, version: 4 } }, blob, 'hash')

    expect([versionOf(row), sent.filter(({ kind }) => kind === 'writeRow').map(({ ifMatch }) => ifMatch)]).toEqual([5, ['"4"', '"4"']])
  })

  test('a row write sent again and refused, because its first try landed late, has landed only when the row holds what was sent', async () => {
    let held = stored(4)
    let writes = 0
    const { reads } = api((request) => {
      if (request.kind !== 'writeRow') {
        return answers(request, held)
      }
      if (++writes === 1) {
        return { status: 0 }
      }
      held = { ...stored(5), state: request.body!.state as string, htmlHash: 'hash' }
      return { status: 412, body: held }
    })
    const other = api(request => request.kind === 'rows' ? { status: 200, body: { member: [stored(4)] } } : { status: 0 })

    expect([versionOf(await reads.writeRow({ iri: DRAFT, version: 1, row: { iri: ROW, version: 4 } }, blob, 'hash')), await other.reads.writeRow({ iri: DRAFT, version: 1, row: { iri: ROW, version: 4 } }, blob, 'hash'), other.sent.filter(({ kind }) => kind === 'writeRow').length]).toEqual([5, 'unknown', 3])
  })

  test('a new row whose answer never came is read back, but never created again', async () => {
    const { reads, sent } = api(request => request.kind === 'rows' ? { status: 200, body: { member: [] } } : { status: 0 })

    expect([await reads.writeRow({ iri: DRAFT, version: 1, row: undefined }, blob, 'hash'), sent.map(({ kind }) => kind)]).toEqual(['unknown', ['createRow', 'read', 'rows']])
  })

  test('a row write refused with a 4xx, or that nobody could send, is refused, and one the API keeps failing on that its row doesn\'t hold is unknown', async () => {
    const write = (status: number) => api(request => request.kind === 'writeRow' ? { status } : answers(request)).reads.writeRow({ iri: DRAFT, version: 1, row: { iri: ROW, version: 4 } }, blob, 'hash')

    expect([await write(403), await write(422), await write(421), await write(503)]).toEqual(['refused', 'refused', 'refused', 'unknown'])
  })
})
