import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { encodeBlob, siteBlobs } from '../../../../test/utils/signed-blobs'
import type { ApiFetch, Redis } from '../owner/ports'
import { createAuthors } from '../access/authors'
import { namesOf } from '../owner/names'
import { rowAuthors } from '../owner/row-authors'
import { rememberedGen } from '../owner/present'
import type { Relay } from '../relay/relay'
import { SESSION_CLOSES } from './closes'
import { createLoad, LOAD_RETRY_MS, newestGen } from './load'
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
  const relay = { join: vi.fn(async () => ({})), leave: vi.fn(), learn: vi.fn(), moved: vi.fn() }
  const load = createLoad({ server: 'a', clock, blobs: siteBlobs, owners: (of, gen) => rowAuthors({ redis: redis.client('a') as unknown as Redis, text: of })(gen), remembered: of => rememberedGen(redis.client('a') as unknown as Redis, of), siteOf: async () => ({ relay: relay as unknown as Relay, fetch }) })
  const person: Person = { id: '', key: 'k', user: '/_api/_/users/a', cookie: 'session=a', site: SITE, text, iri: LIVE, room: ROOM, target: LIVE }
  let loaded: Uint8Array | undefined | 'pending' = 'pending'
  const start = (documentName = ROOM) => load({ documentName, context: { ...person, room: documentName } }).then(y => loaded = y)
  return { redis, clock, rows, fetch, relay, start, loaded: () => loaded }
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

  test('a row on a lower gen than the window\'s room tells the relay the room moved down to it, and loads nothing', async () => {
    const world = loading()
    world.rows.push(rowItem(1, 'first'))
    await world.start(`${SITE}${LIVE}#html@4`)

    expect([world.loaded(), world.relay.moved.mock.calls]).toEqual([undefined, [[text, `${SITE}${LIVE}#html@4`, 1]]])
  })

  test('a window on the gen Redis remembers, above its text\'s row, waits for that gen\'s row', async () => {
    const world = loading()
    await world.redis.client('t').set(namesOf(text).gen, '2')
    world.rows.push(rowItem(1, 'first'))
    world.start(`${SITE}${LIVE}#html@2`)
    await world.clock.advance(LOAD_RETRY_MS * 3)
    const early = world.loaded()
    world.rows.splice(0, 1, rowItem(2, 'second'))
    await world.clock.advance(LOAD_RETRY_MS)

    expect([early, text_(world.loaded()), world.relay.moved.mock.calls]).toEqual(['pending', 'second', []])
  })

  test('a window above the gen Redis remembers and its text\'s row is moved down to the newer of them', async () => {
    const world = loading()
    await world.redis.client('t').set(namesOf(text).gen, '3')
    world.rows.push(rowItem(1, 'first'))
    await world.start(`${SITE}${LIVE}#html@9`)

    expect(world.relay.moved.mock.calls).toEqual([[text, `${SITE}${LIVE}#html@9`, 3]])
  })

  test('a row below the gen Redis remembers for its text is waited past, never loaded or moved to', async () => {
    const world = loading()
    await world.redis.client('t').set(namesOf(text).gen, '3')
    world.rows.push(rowItem(1, 'replayed'))
    world.start(`${SITE}${LIVE}#html@3`)
    await world.clock.advance(LOAD_RETRY_MS * 3)
    const early = world.loaded()
    world.rows.splice(0, 1, rowItem(3, 'current'))
    await world.clock.advance(LOAD_RETRY_MS)

    expect([early, text_(world.loaded()), world.relay.moved.mock.calls]).toEqual(['pending', 'current', []])
  })

  test('a window below the gen Redis remembers learns that gen, even beside a row on its own older gen', async () => {
    const world = loading()
    await world.redis.client('t').set(namesOf(text).gen, '3')
    world.rows.push(rowItem(1, 'replayed'))
    await world.start(`${SITE}${LIVE}#html@1`)

    expect([world.loaded(), world.relay.learn.mock.calls]).toEqual([undefined, [[text, 3]]])
  })
})

describe('a room whose remembered gen Redis cannot read', () => {
  test('is refused as Redis lost, so the window tries again, and its loader leaves the relay', async () => {
    const world = loading()
    world.rows.push(rowItem(0, 'first'))
    world.redis.down = true

    const refused = await world.start().then(() => undefined, (error: { reason?: string }) => error.reason)

    expect([refused, world.relay.leave.mock.calls.length, world.loaded()]).toEqual([SESSION_CLOSES.redis.reason, 1, 'pending'])
  })
})

describe('the newest gen a window\'s text is known at', () => {
  const DRAFT = `${LIVE}-draft-1`

  async function newestOf({ remembered, live, draft }: { remembered?: number, live?: number, draft?: number }) {
    const redis = createFakeRedis()
    remembered === undefined || await redis.client('t').set(namesOf(text).gen, String(remembered))
    const gens: Record<string, number | undefined> = { [LIVE]: live, [DRAFT]: draft }
    const fetch: ApiFetch = async (_, request) => {
      const gen = gens[String(request.query?.component)]
      return { status: 200, headers: {}, body: { member: gen === undefined ? [] : [rowItem(gen, 'words')] } }
    }
    const person: Person = { id: '', key: 'k', user: '/_api/_/users/a', cookie: 'session=a', site: SITE, text, iri: LIVE, room: ROOM, target: DRAFT }
    return newestGen(person, { fetch, blobs: siteBlobs, remembered: of => rememberedGen(redis.client('a') as unknown as Redis, of) })
  }

  test('is the newest of the one Redis remembers and each version\'s row', async () => {
    expect([
      await newestOf({ remembered: 3, live: 2, draft: 5 }),
      await newestOf({ remembered: 3, live: 6, draft: 1 }),
      await newestOf({ remembered: 7, live: 6, draft: 5 }),
      await newestOf({ live: 2 }),
      await newestOf({}),
    ]).toEqual([5, 6, 7, 2, -1])
  })
})
