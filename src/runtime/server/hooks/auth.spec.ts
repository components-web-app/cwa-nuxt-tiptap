import { describe, expect, test } from 'vitest'
import { fakeApi, HOST, roomOf, serverFetchOver } from '../../../../test/utils/site-collaboration'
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
  })
  const join = (cookie = 'session=a', token = '7') => auth({ requestHeaders: new Headers({ 'cookie': cookie, 'x-forwarded-host': HOST }), documentName: roomOf(), context: { address: '127.0.0.1' }, token })
  return { fake, join, authors, letIn, claims, redis: redisServer }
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
    ['of 1001 IDs', Array.from({ length: 1001 }, (_, at) => at).join(',')],
  ])('a token %s is refused, claiming nothing', async (_, token) => {
    const { join, claims } = world()

    await expect(join('session=a', token)).rejects.toThrow()
    expect(claims).toEqual([])
  })

  test('a token of 1000 editor IDs is let in', async () => {
    const { join } = world()

    await expect(join('session=a', Array.from({ length: 1000 }, (_, at) => at).join(','))).resolves.toBeDefined()
  })
})
