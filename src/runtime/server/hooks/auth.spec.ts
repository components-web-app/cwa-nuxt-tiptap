import { describe, expect, test } from 'vitest'
import { fakeApi, HOST, roomOf, serverFetchOver } from '../../../../test/utils/site-collaboration'
import { createApiFetch } from '../saving/api'
import { createJoinThrottle } from '../access/join-throttle'
import { createTextAccess } from '../access/text-of'
import type { ApiResponse } from '../owner/ports'
import { createAuth } from './auth'

function world() {
  const fake = fakeApi()
  const textAccess = createTextAccess(async () => createApiFetch(cookie => serverFetchOver(() => fake)({ cookie }) as never))
  const auth = createAuth({ textAccess, joins: createJoinThrottle({ limit: 300, windowMs: 60_000 }), letIn: () => {}, known: () => false, log: () => {} })
  const join = (cookie = 'session=a') => auth({ requestHeaders: new Headers({ 'cookie': cookie, 'x-forwarded-host': HOST }), documentName: roomOf(), context: { address: '127.0.0.1' } })
  return { fake, join }
}

describe('letting a window in', () => {
  test('its person is the user the API\'s /me names for its cookie, asked once at connect as a background request', async () => {
    const { fake, join } = await world()

    const person = await join()

    expect([person.user, fake.api.requests.filter(({ request }) => request === '/me')]).toEqual([`/_api/_/users/session=a`, [{ cookie: 'session=a', method: 'GET', request: '/me', background: true }]])
  })

  test('a window whose /me is refused is refused, though the API lets it edit the text', async () => {
    const { fake, join } = await world()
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
