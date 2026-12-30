import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { blobs } from '../../../../test/utils/signed-blobs'
import type { StateBlob } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Answer, OwnerRequest } from '../linking/relay-write'
import { createApiWrites } from '../saving/api-writes'
import { guardsOf } from './term'
import type { Fresh } from './core'
import { fenceRow } from './fence'

const ROW = '/_/collaboration_states/1'

function stored(more: Partial<StateBlob> = {}, version = 3) {
  const doc = new Y.Doc()
  doc.getText('default').insert(0, 'Hello')
  const state = blobs.encode({ y: Y.encodeStateAsUpdate(doc), gen: 1, lineage: 'l-1', term: 4, server: 'old', ops: 6, ...more }, 'h')
  return { '@id': ROW, 'state': state, 'htmlHash': 'h', 'forVersion': 2, '_metadata': { version } }
}

function api(answers: ((request: OwnerRequest) => Answer)[], rereads: unknown[] = []) {
  const sent: OwnerRequest[] = []
  return {
    sent,
    send: async (request: OwnerRequest) => {
      sent.push(request)
      return answers.shift()!(request)
    },
    reread: async () => readRow(rereads.shift(), blobs),
  }
}

const written = (request: OwnerRequest, version = 4) => ({ status: 200, body: { ...stored(), state: request.body!.state, _metadata: { version } } })
const blobOf = (request: OwnerRequest) => blobs.decode(request.body!.state as string, 'h')
function fence(row: Row, world: ReturnType<typeof api>, gen?: number) {
  const writes = createApiWrites({ term: guardsOf(() => true), send: world.send, readers: () => [{ server: 'new', conn: 'c' }], same: (one, other) => one === other })
  const readBack = async (): Promise<Fresh> => ({ gone: false, iri: '/c/1', draft: true, version: 2, html: null, row: await world.reread(), item: {} })
  return fenceRow({ iri: '/c/1', row, term: 5, server: 'new', gen, blobs, write: write => writes.write(write, 'any'), readBack, reread: () => world.reread() })
}

describe('the fence', () => {
  test('writes the term and this server into the row with If-Match on its version and no forVersion, keeping its history, lineage and count of operations', async () => {
    const world = api([written])
    const fenced = await fence(readRow(stored(), blobs)!, world)
    const blob = blobOf(world.sent[0]!)

    expect([world.sent[0]!.ifMatch, 'forVersion' in world.sent[0]!.body!, blob?.term, blob?.server, blob?.gen, blob?.lineage, blob?.ops, 'row' in fenced]).toEqual(['"3"', false, 5, 'new', 1, 'l-1', 6, true])
  })

  test('records a new generation when it is given one', async () => {
    const world = api([written])
    await fence(readRow(stored(), blobs)!, world, 3)

    expect(blobOf(world.sent[0]!)?.gen).toBe(3)
  })

  test('refused by a newer row of a lower term, reads again and tries again on the new version', async () => {
    const world = api([() => ({ status: 412 }), request => written(request, 6)], [stored({ term: 4 }, 5)])
    const fenced = await fence(readRow(stored(), blobs)!, world)

    expect([world.sent.map(({ ifMatch }) => ifMatch), 'row' in fenced && fenced.row.version]).toEqual([['"3"', '"5"'], 6])
  })

  test('stops once a row of a higher term holds it, and says which row', async () => {
    const world = api([() => ({ status: 412 })], [stored({ term: 7, server: 'other' }, 5)])
    const fenced = await fence(readRow(stored(), blobs)!, world)

    expect(['higher' in fenced && fenced.higher.server, world.sent.length]).toEqual(['other', 1])
  })

  test('stops at a row of its own term that it never wrote, as a second server counting alone would leave', async () => {
    const world = api([() => ({ status: 412 })], [stored({ term: 5, server: 'other' }, 5)])
    const fenced = await fence(readRow(stored(), blobs)!, world)

    expect(['higher' in fenced && fenced.higher.server, world.sent.length]).toEqual(['other', 1])
  })

  test('a lost answer whose re-read holds the state it sent counts as fenced', async () => {
    const world = api([() => ({ status: 0 })])
    const row = readRow(stored(), blobs)!
    world.reread = async () => readRow({ ...stored(), state: world.sent[0]!.body!.state, _metadata: { version: 4 } }, blobs)
    const fenced = await fence(row, world)

    expect(['row' in fenced && fenced.row.version, world.sent.length]).toEqual([4, 1])
  })

  test('a lost answer whose re-read doesn\'t hold the state it sent fails the fence, never sending it again', async () => {
    const world = api([() => ({ status: 0 })], [stored()])
    const fenced = await fence(readRow(stored(), blobs)!, world)

    expect([fenced, world.sent.length]).toEqual([{ failed: 0 }, 1])
  })

  test('any other refusal fails the fence with its status', async () => {
    const world = api([() => ({ status: 403 })])

    expect(await fence(readRow(stored(), blobs)!, world)).toEqual({ failed: 403 })
  })
})
