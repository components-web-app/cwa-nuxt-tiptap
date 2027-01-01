import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { encodeBlob, siteBlobs } from '../../../../test/utils/signed-blobs'
import type { ApiFetch, Redis } from '../owner/ports'
import { namesOf } from '../owner/names'
import { rememberedGen } from '../owner/present'
import type { CloseWhy, Relay } from '../relay/relay'
import { SESSION_CLOSES } from './closes'
import { createLoad, LOAD_RETRY_MS } from './load'
import type { Person } from './sessions'

const SITE = 'site.test'
const LIVE = '/_api/component/html_contents/1'
const DRAFT = `${LIVE}-draft-1`
const ROOM = `${SITE}${LIVE}#html@0`
const text = { site: SITE, iri: LIVE, field: 'html' }

function yOf(words: string) {
  const doc = new Y.Doc()
  doc.getText('t').insert(0, words)
  return Y.encodeStateAsUpdate(doc)
}

function rowItem(gen: number, words: string) {
  return { '@id': '/_/collaboration_states/1', 'state': encodeBlob({ y: yOf(words), gen, lineage: 'l', term: 1, server: 's', ops: 0 }, 'h', text), 'htmlHash': 'h', 'forVersion': 1, '_metadata': { version: 1 } }
}

type Answer = Awaited<ReturnType<ApiFetch>>

function loading({ target = LIVE }: { target?: string } = {}) {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const rows: unknown[] = []
  const draftRows: unknown[] = []
  const draftAnswers: (Answer | 'lost')[] = []
  const fetch = vi.fn<ApiFetch>(async (_url, request) => {
    if ((request.query as Record<string, unknown> | undefined)?.component !== DRAFT) {
      return { status: 200, headers: {}, body: { member: rows } }
    }
    const answer = draftAnswers.shift()
    if (answer === 'lost') {
      throw new Error('timeout')
    }
    return answer ?? { status: 200, headers: {}, body: { member: draftRows } }
  })
  const relay = { join: vi.fn(async (_joining: { ended?: (why: CloseWhy) => void }) => ({})), leave: vi.fn(), learn: vi.fn(), moved: vi.fn() }
  const load = createLoad({ server: 'a', clock, blobs: siteBlobs, remembered: of => rememberedGen(redis.client('a') as unknown as Redis, of), siteOf: async () => ({ relay: relay as unknown as Relay, fetch }) })
  const person: Person = { id: '', key: 'k', user: '/_api/_/users/a', cookie: 'session=a', site: SITE, text, iri: LIVE, room: ROOM, target, ids: new Set() }
  let loaded: Uint8Array | undefined | 'pending' = 'pending'
  const start = (documentName = ROOM) => load({ documentName, context: { ...person, room: documentName } }).then(y => loaded = y)
  return { redis, clock, rows, draftRows, draftAnswers, fetch, relay, start, loaded: () => loaded }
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

describe('loading a room from its row alone', () => {
  test('loads its gen\'s row at once, asking the relay nothing but to hold the text, with no owner answering', async () => {
    const world = loading()
    world.rows.push(rowItem(0, 'the row'))
    await world.start()

    expect([text_(world.loaded()), Object.fromEntries(Object.entries(world.relay).map(([name, called]) => [name, called.mock.calls.length]))]).toEqual(['the row', { join: 1, leave: 0, learn: 0, moved: 0 }])
  })

  test('ended by the relay while it waits for its row, as when its text is gone, closes as the relay ended it and never loads', async () => {
    const world = loading()
    let closed: string | undefined
    world.start().catch((error: { reason?: string }) => closed = error.reason)
    await world.clock.advance(LOAD_RETRY_MS)
    world.relay.join.mock.calls[0]![0].ended!('gone')
    world.rows.push(rowItem(0, 'the row'))
    await world.clock.advance(LOAD_RETRY_MS)

    expect([closed, world.relay.leave.mock.calls.length, world.loaded()]).toEqual([SESSION_CLOSES.gone.reason, 1, 'pending'])
  })

  test('ended by the relay as refused, closes as closed', async () => {
    const world = loading()
    let closed: string | undefined
    world.start().catch((error: { reason?: string }) => closed = error.reason)
    await world.clock.advance(LOAD_RETRY_MS)
    world.relay.join.mock.calls[0]![0].ended!('refused')
    await world.clock.advance(0)

    expect(closed).toBe(SESSION_CLOSES.closed.reason)
  })
})

describe('the draft\'s row (finding 1a)', () => {
  test.each([
    ['answered 500', { status: 500, headers: {}, body: {} }],
    ['answered 403', { status: 403, headers: {}, body: {} }],
    ['never answered', 'lost'],
  ] as const)('%s is read again, and the published version\'s row is never loaded in its place', async (_, failure) => {
    const world = loading({ target: DRAFT })
    world.rows.push(rowItem(0, 'the published row'))
    world.draftAnswers.push(failure, failure)
    world.start()
    await world.clock.advance(LOAD_RETRY_MS)
    const early = world.loaded()
    world.draftRows.push(rowItem(0, 'the draft row'))
    await world.clock.advance(LOAD_RETRY_MS)

    expect([early, text_(world.loaded())]).toEqual(['pending', 'the draft row'])
  })

  test('failing to be read never moves a window above the gen Redis remembers down to it', async () => {
    const world = loading({ target: DRAFT })
    await world.redis.client('t').set(namesOf(text).gen, '3')
    world.draftAnswers.push({ status: 500, headers: {}, body: {} })
    world.draftRows.push(rowItem(5, 'the draft row'))
    world.start(`${SITE}${LIVE}#html@5`)
    await world.clock.advance(LOAD_RETRY_MS)

    expect([text_(world.loaded()), world.relay.moved.mock.calls]).toEqual(['the draft row', []])
  })

  test('answered with no member, loads the published version\'s row', async () => {
    const world = loading({ target: DRAFT })
    world.rows.push(rowItem(0, 'the published row'))
    await world.start()

    expect(text_(world.loaded())).toBe('the published row')
  })

  test('answered with a member it can\'t read, waits for the draft\'s row and never loads the published one', async () => {
    const world = loading({ target: DRAFT })
    world.rows.push(rowItem(0, 'the published row'))
    world.draftRows.push({ ...rowItem(0, 'unsigned'), state: 'not a signed state' })
    world.start()
    await world.clock.advance(LOAD_RETRY_MS * 3)
    const early = world.loaded()
    world.draftRows.splice(0, 1, rowItem(0, 'the draft row'))
    await world.clock.advance(LOAD_RETRY_MS)

    expect([early, text_(world.loaded())]).toEqual(['pending', 'the draft row'])
  })

  test('failing 50 times, fails the load, and its loader leaves the relay', async () => {
    const world = loading({ target: DRAFT })
    world.rows.push(rowItem(0, 'the published row'))
    world.draftAnswers.push(...Array.from({ length: 60 }, () => ({ status: 500, headers: {}, body: {} })))
    let failed: string | undefined
    world.start().catch((error: Error) => failed = error.message)
    await world.clock.advance(LOAD_RETRY_MS * 50)

    expect([failed, world.relay.leave.mock.calls.length, world.loaded()]).toEqual([`${ROOM} has no state yet`, 1, 'pending'])
  })
})

describe('a room whose remembered gen Redis cannot read', () => {
  test('is refused as Redis lost, so the window tries again, and its loader leaves the relay', async () => {
    const world = loading()
    world.rows.push(rowItem(0, 'first'))
    world.redis.down = true

    const refused = await world.start().then(() => undefined, (error: { reason?: string }) => error.reason)

    expect([refused, world.relay.leave.mock.calls.length, world.loaded()]).toEqual([SESSION_CLOSES.tryAgain.reason, 1, 'pending'])
  })
})
