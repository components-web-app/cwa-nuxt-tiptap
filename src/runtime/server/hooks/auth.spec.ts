import { describe, expect, test } from 'vitest'
import { fakeApi, HOST, LIVE, roomOf, serverFetchOver } from '../../../../test/utils/site-collaboration'
import { createApiFetch } from '../saving/api'
import { createJoinThrottle } from '../access/join-throttle'
import { createTextAccess } from '../access/text-of'
import type { ApiResponse, Redis } from '../owner/ports'
import { TAKEN_REASON } from '../../co-editing/shared-text'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createAuthors } from '../access/authors'
import { SESSION_CLOSES } from './closes'
import { createAuth } from './auth'
import type { Person } from './sessions'

function world() {
  const fake = fakeApi()
  const redisServer = createFakeRedis()
  const redis = redisServer.client('a') as unknown as Redis
  const authors = createAuthors({ redis, key: 'authors' })
  const textAccess = createTextAccess(async () => createApiFetch(cookie => serverFetchOver(() => fake)({ cookie }) as never))
  const letIn: Person[] = []
  const claims: [Person, number[]][] = []
  const gens = { newest: async (_: Person) => -1 }
  const auth = createAuth({
    textAccess,
    joins: createJoinThrottle({ limit: 300, windowMs: 60_000 }),
    letIn: person => letIn.push(person),
    known: () => false,
    log: () => {},
    claim: (person, ids) => {
      claims.push([person, ids])
      return authors.claim(ids, person.user)
    },
    newestGen: person => gens.newest(person),
  })
  const join = (cookie = 'session=a', token = '7', gen = 0) => auth({ requestHeaders: new Headers({ 'cookie': cookie, 'x-forwarded-host': HOST }), documentName: roomOf(LIVE, gen), context: { address: '127.0.0.1' }, token })
  return { fake, join, authors, letIn, claims, gens, redis: redisServer }
}

describe('letting a window in', () => {
  test('its person is the user the API\'s /me names for its cookie, asked once at connect as a background request', async () => {
    const { fake, join } = world()

    const person = await join()

    expect([person.user, fake.api.requests.filter(({ request }) => request === '/me')]).toEqual([`/_api/_/users/session=a`, [{ cookie: 'session=a', method: 'GET', request: '/me', background: true }]])
  })

  test('a window whose /me is refused is refused, though the API lets it edit the text', async () => {
    const { fake, join } = world()
    fake.api.users['session=a'] = null

    await expect(join()).rejects.toThrow()
  })

  test.each([
    ['a refusal whose body names an @id', { status: 401, headers: {}, body: { '@id': '/errors/401' } }],
    ['an answer that names no @id', { status: 200, headers: {}, body: { '@type': 'User' } }],
  ])('a window whose /me is %s is refused', async (_, me: ApiResponse) => {
    const fake = fakeApi()
    const real = createApiFetch(cookie => serverFetchOver(() => fake)({ cookie }) as never)
    const textAccess = createTextAccess(async () => async (url, request) => new URL(url).pathname === '/me' ? me : real(url, request))

    await expect(textAccess.userOf(HOST, 'session=a')).rejects.toMatchObject({ status: me.status })
  })
})

describe('a window\'s editor IDs, named in its join\'s token', () => {
  test('are claimed for its user before it is let in', async () => {
    const { join, authors, letIn, claims } = world()

    const person = await join('session=a', '7,4294967295')

    expect([claims.map(([who, ids]) => [who === person, ids]), letIn, await authors.owner(7), await authors.owner(4294967295)]).toEqual([[[true, [7, 4294967295]]], [person], '/_api/_/users/session=a', '/_api/_/users/session=a'])
  })

  test('the same user, through another cookie, may name them again', async () => {
    const { fake, join } = world()
    fake.api.users['session=a2'] = '/_api/_/users/session=a'
    await join('session=a', '7')

    await expect(join('session=a2', '7')).resolves.toMatchObject({ user: '/_api/_/users/session=a' })
  })

  test('one another user owns refuses the join as taken, never as forbidden, and lets nobody in', async () => {
    const { join, letIn } = world()
    await join('session=a', '7')

    await expect(join('session=b', '8,7')).rejects.toMatchObject({ reason: TAKEN_REASON })
    expect(letIn).toHaveLength(1)
  })

  test('a claim Redis cannot answer refuses the join as Redis lost, never as forbidden, and lets nobody in', async () => {
    const { join, letIn, redis } = world()
    redis.down = true

    await expect(join('session=a', '7')).rejects.toMatchObject({ reason: SESSION_CLOSES.redis.reason })
    expect(letIn).toEqual([])
  })

  test.each([
    ['empty', ''],
    ['of words', 'abc'],
    ['ending in a comma', '7,'],
    ['with an empty ID', '7,,8'],
    ['with a negative ID', '-1'],
    ['with an ID past 32 bits', '4294967296'],
    ['of 65 IDs', Array.from({ length: 65 }, (_, at) => at).join(',')],
  ])('a token %s is refused, claiming nothing', async (_, token) => {
    const { join, claims } = world()

    await expect(join('session=a', token)).rejects.toThrow()
    expect(claims).toEqual([])
  })

  test('a token of 64 editor IDs is let in', async () => {
    const { join } = world()

    await expect(join('session=a', Array.from({ length: 64 }, (_, at) => at).join(','))).resolves.toBeDefined()
  })
})

describe('the gen a window joins', () => {
  test.each([
    ['the newest one its text is known at', 3, 3],
    ['the next one, as after a Publish', 3, 4],
    ['an older one, to be told the newest', 3, 1],
    ['0, with no gen known', -1, 0],
    ['1, with no gen known', -1, 1],
  ])('%s is let in', async (_, newest, gen) => {
    const { join, gens, letIn } = world()
    gens.newest = async () => newest

    const person = await join('session=a', '7', gen)

    expect(letIn).toEqual([person])
  })

  test.each([
    ['two above the newest one its text is known at', 3, 5],
    ['2, with no gen known', -1, 2],
    ['2^31 - 1', 3, 2 ** 31 - 1],
  ])('%s is refused, claiming nothing and letting nobody in', async (_, newest, gen) => {
    const { join, gens, letIn, claims } = world()
    gens.newest = async () => newest

    await expect(join('session=a', '7', gen)).rejects.toThrow()
    expect([letIn, claims]).toEqual([[], []])
  })

  test('is asked about as the window\'s person, once it is known to be that user', async () => {
    const { join, gens } = world()
    const asked: Person[] = []
    gens.newest = async (person) => {
      asked.push(person)
      return 0
    }

    const person = await join()

    expect([asked.length, asked[0] === person, person.user]).toEqual([1, true, '/_api/_/users/session=a'])
  })

  test('a newest gen Redis cannot read refuses the join as Redis lost, claiming nothing and letting nobody in', async () => {
    const { join, gens, letIn, claims } = world()
    gens.newest = async () => {
      throw new Error('Redis is down')
    }

    await expect(join()).rejects.toMatchObject({ reason: SESSION_CLOSES.redis.reason })
    expect([letIn, claims]).toEqual([[], []])
  })
})
