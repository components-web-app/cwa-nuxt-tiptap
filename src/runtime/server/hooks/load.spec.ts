import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { encodeStateBlob } from '../text/state-blob'
import { namesOf } from '../owner/names'
import type { ApiFetch } from '../owner/ports'
import type { Relay } from '../relay/relay'
import { COMPACTING_WAIT_MS, createLoad, LOAD_RETRY_MS } from './load'
import type { Person } from './sessions'

const SITE = 'site.test'
const LIVE = '/_api/component/html_contents/1'
const ROOM = `${SITE}${LIVE}#html@0`
const text = { site: SITE, iri: LIVE, field: 'html' }

function yOf(words: string) {
  const doc = new Y.Doc()
  doc.getText('t').insert(0, words)
  return Y.encodeStateAsUpdate(doc)
}

function rowItem(gen: number, words: string) {
  return { '@id': '/_/collaboration_states/1', 'state': encodeStateBlob({ y: yOf(words), gen, lineage: 'l', term: 1, server: 's', ops: 0 }), 'htmlHash': 'h', 'forVersion': 1, '_metadata': { version: 1 } }
}

function loading() {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const rows: unknown[] = []
  const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: {}, body: { member: rows } }))
  const relay = { join: vi.fn(async () => ({})), leave: vi.fn(), learn: vi.fn() } as unknown as Relay
  const load = createLoad({ server: 'a', clock, redis: redis.client('a'), siteOf: async () => ({ relay, fetch }) })
  const person: Person = { id: '', key: 'k', cookie: 'session=a', site: SITE, text, iri: LIVE, room: ROOM, target: LIVE }
  let loaded: Uint8Array | undefined | 'pending' = 'pending'
  const start = () => load({ documentName: ROOM, context: person }).then(y => loaded = y)
  return { redis, clock, rows, fetch, start, loaded: () => loaded }
}

const text_ = (y: unknown) => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, y as Uint8Array)
  return doc.getText('t').toString()
}

describe('loading a room', () => {
  test('S3: waits while its text is compacting, and loads the row compaction wrote once it ends', async () => {
    const world = loading()
    await world.redis.client('owner').set(namesOf(text).compacting, 'owner', 'PX', 10_000, 'NX')
    world.rows.push(rowItem(0, 'old'))
    world.start()
    await world.clock.advance(LOAD_RETRY_MS * 3)
    const early = [world.loaded(), world.fetch.mock.calls.length]

    world.rows.splice(0, 1, rowItem(0, 'compacted'))
    await world.redis.client('owner').set(namesOf(text).compacting, 'x', 'PX', 1)
    await world.clock.advance(LOAD_RETRY_MS * 2)

    expect([early, text_(world.loaded())]).toEqual([['pending', 0], 'compacted'])
  })

  test('S3: waits for compaction no more than 10 s', async () => {
    const world = loading()
    await world.redis.client('owner').set(namesOf(text).compacting, 'owner', 'NX')
    world.rows.push(rowItem(0, 'row'))
    world.start()

    await world.clock.advance(COMPACTING_WAIT_MS - LOAD_RETRY_MS)
    const early = world.loaded()
    await world.clock.advance(LOAD_RETRY_MS * 2)

    expect([early, text_(world.loaded())]).toEqual(['pending', 'row'])
  })

  test('waits for the first row while the owner writes it', async () => {
    const world = loading()
    world.start()
    await world.clock.advance(LOAD_RETRY_MS * 3)
    const early = world.loaded()

    world.rows.push(rowItem(0, 'first'))
    await world.clock.advance(LOAD_RETRY_MS)

    expect([early, text_(world.loaded())]).toEqual(['pending', 'first'])
  })
})
