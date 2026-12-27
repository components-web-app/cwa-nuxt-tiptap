import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { encodeBlob, siteBlobs } from '../../../../test/utils/signed-blobs'
import type { ApiFetch, Redis } from '../owner/ports'
import { createAuthors } from '../access/authors'
import { namesOf } from '../owner/names'
import { rowAuthors } from '../owner/row-authors'
import type { Relay } from '../relay/relay'
import { createLoad, LOAD_RETRY_MS } from './load'
import type { Person } from './sessions'

const SITE = 'site.test'
const LIVE = '/_api/component/html_contents/1'
const ROOM = `${SITE}${LIVE}#html@0`
const text = { site: SITE, iri: LIVE, field: 'html' }

function yOf(words: string, client?: number) {
  const doc = new Y.Doc()
  client === undefined || (doc.clientID = client)
  doc.getText('t').insert(0, words)
  return Y.encodeStateAsUpdate(doc)
}

function rowItem(gen: number, words: string, client?: number) {
  const authors = { users: ['/_api/_/users/ann'], ids: client === undefined ? [] : [[client, 0]] as [number, number][] }
  return { '@id': '/_/collaboration_states/1', 'state': encodeBlob({ y: yOf(words, client), gen, lineage: 'l', term: 1, server: 's', ops: 0, authors }, 'h', text), 'htmlHash': 'h', 'forVersion': 1, '_metadata': { version: 1 } }
}

function loading() {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const rows: unknown[] = []
  const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: {}, body: { member: rows } }))
  const relay = { join: vi.fn(async () => ({})), leave: vi.fn(), learn: vi.fn() } as unknown as Relay
  const load = createLoad({ server: 'a', clock, blobs: siteBlobs, owners: (of, gen) => rowAuthors({ redis: redis.client('a') as unknown as Redis, text: of })(gen), siteOf: async () => ({ relay, fetch }) })
  const person: Person = { id: '', key: 'k', user: '/_api/_/users/a', cookie: 'session=a', site: SITE, text, iri: LIVE, room: ROOM, target: LIVE }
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
  test('waits for the first row while the owner writes it', async () => {
    const world = loading()
    world.start()
    await world.clock.advance(LOAD_RETRY_MS * 3)
    const early = world.loaded()

    world.rows.push(rowItem(0, 'first'))
    await world.clock.advance(LOAD_RETRY_MS)

    expect([early, text_(world.loaded())]).toEqual(['pending', 'first'])
  })

  test('a room loaded from a row puts that row\'s owners back in Redis for its generation before it is served', async () => {
    const world = loading()
    world.rows.push(rowItem(0, 'first', 77))
    await world.start()

    expect([text_(world.loaded()), await createAuthors({ redis: world.redis.client('t') as unknown as Redis, key: namesOf(text).authors(0) }).owner(77)]).toEqual(['first', '/_api/_/users/ann'])
  })
})
