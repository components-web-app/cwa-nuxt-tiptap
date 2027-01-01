import { describe, expect, test, vi } from 'vitest'
import { fakeApi, HOST, LIVE, roomOf, serverFetchOver } from '../../../../test/utils/site-collaboration'
import { createRelayWorld, roomAt, SITE } from '../../../../test/utils/relay-world'
import { TEST_SECRET } from '../../../../test/utils/signed-blobs'
import { createApiFetch } from '../saving/api'
import { createJoinThrottle } from '../access/join-throttle'
import { createTextAccess } from '../access/text-of'
import type { ApiFetch, ApiResponse } from '../owner/ports'
import type { Text } from '../owner/names'
import { MISDIRECTED } from '../linking/relay-write'
import type { Answer } from '../linking/relay-write'
import { createGrants, GRANT_MS } from '../access/grants'
import { pairOf as pairFor, TRY_AGAIN_REASON, UNAPPLIED_REASON } from '../../co-editing/shared-text'
import { createAuth } from './auth'
import type { Person } from './sessions'

const NOW = 1_800_000_000_000
const USER = '/_api/_/users/session=a'
const SCOPE = { site: HOST, iri: LIVE, field: 'html', gen: 0, user: USER }
const grants = createGrants(TEST_SECRET)
const pairOf = (scope = SCOPE, clientId = 7, at = NOW) => pairFor(grants.issue(scope, at, clientId))

function world({ limit = 300, claim = (_: number) => true, status, refused = () => {} }: { limit?: number, claim?: (id: number) => boolean, status?: number | Error, refused?: (text: Text, person: string) => void } = {}) {
  const fake = fakeApi()
  const real = createApiFetch(cookie => serverFetchOver(() => fake)({ cookie }) as never)
  const textAccess = createTextAccess(async () => status === undefined ? real : async () => status instanceof Error ? Promise.reject(status) : { status, headers: {} })
  const letIn: Person[] = []
  const claimed: number[] = []
  const logged: [string, unknown][] = []
  const auth = createAuth({
    textAccess,
    joins: createJoinThrottle({ limit, windowMs: 60_000 }),
    claim: id => (claimed.push(id), claim(id)),
    letIn: person => letIn.push(person),
    known: () => false,
    log: (event, fields) => void logged.push([event, fields]),
    grants,
    refused,
    now: () => NOW,
  })
  const join = (cookie = 'session=a', token = pairOf(), documentName = roomOf(), host = HOST) => auth({ requestHeaders: new Headers({ 'cookie': cookie, 'x-forwarded-host': host }), documentName, context: { address: '127.0.0.1' }, token })
  return { fake, join, letIn, claimed, logged }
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

describe('a window\'s editor IDs, named in its join\'s token with their grants', () => {
  test('are those the server issued to its user for its text and gen, the whole 53 bits of each', async () => {
    const { join, letIn } = world()

    const person = await join('session=a', [pairOf(SCOPE, 7), pairOf(SCOPE, Number.MAX_SAFE_INTEGER)].join(','))

    expect([[...person.ids], letIn]).toEqual([[7, Number.MAX_SAFE_INTEGER], [person]])
  })

  test.each([
    ['gen', { ...SCOPE, gen: 2 }, roomOf(LIVE, 2)],
    ['field', { ...SCOPE, field: 'title' }, `${HOST}${LIVE}#title@0`],
  ])('are named for the room\'s own %s', async (_, scope, room) => {
    const { join } = world()

    expect([...(await join('session=a', pairOf(scope, 9), room)).ids]).toEqual([9])
  })

  test('the same user, through another cookie, may name them again', async () => {
    const { fake, join } = world()
    fake.api.users['session=a2'] = USER

    expect([...(await join('session=a2', pairOf())).ids]).toEqual([7])
  })

  test.each([
    ['another user', { ...SCOPE, user: '/_api/_/users/session=b' }, NOW],
    ['another text', { ...SCOPE, iri: '/_api/component/html_contents/2' }, NOW],
    ['another field', { ...SCOPE, field: 'title' }, NOW],
    ['another gen', { ...SCOPE, gen: 1 }, NOW],
    ['another site', { ...SCOPE, site: 'other.test' }, NOW],
    ['more than a week ago', SCOPE, NOW - GRANT_MS - 1],
  ])('one issued for %s is not the window\'s, though the window is let in', async (_, scope, at) => {
    const { join, letIn } = world()

    const person = await join('session=a', [pairOf(scope, 8, at), pairOf(SCOPE, 7)].join(','))

    expect([[...person.ids], letIn]).toEqual([[7], [person]])
  })

  test('one whose grant was signed under another secret is not the window\'s', async () => {
    const { join } = world()
    const { grant } = createGrants(`${TEST_SECRET} and more`).issue(SCOPE, NOW, 8)

    expect([...(await join('session=a', `8.${grant}`)).ids]).toEqual([])
  })

  test('a token naming none lets the window in with no editor ID of its own', async () => {
    const { join } = world()

    expect([...(await join('session=a', '')).ids]).toEqual([])
  })

  test.each([
    ['of words', 'abc'],
    ['of editor IDs alone', '7,8'],
    ['ending in a comma', `${pairOf()},`],
    ['with an empty pair', `${pairOf()},,${pairOf()}`],
    ['of 65 pairs', Array.from({ length: 65 }, (_, at) => pairOf(SCOPE, at + 1)).join(',')],
  ])('a token %s is refused without asking the API, and nobody is let in', async (_, token) => {
    const { fake, join, letIn } = world()

    await expect(join('session=a', token)).rejects.not.toMatchObject({ reason: expect.anything() })
    expect([letIn, fake.api.requests]).toEqual([[], []])
  })

  test('a token of 64 pairs is let in', async () => {
    const { join } = world()

    expect((await join('session=a', Array.from({ length: 64 }, (_, at) => pairOf(SCOPE, at + 1)).join(','))).ids.size).toBe(64)
  })
})

describe('a join the API can\'t answer for', () => {
  test.each([
    ['a server error', 502, { status: 502, cause: 'api' }],
    ['no answer in time, or no network', 0, { status: 0, cause: 'api' }],
    ['an error on the way', new TypeError('down'), { status: 0, cause: 'TypeError' }],
  ])('with %s is closed to be tried again with the reason every page already rejoins on, and nobody is let in, with the cause in the log', async (_, status, logged) => {
    const made = world({ status })

    await expect(made.join()).rejects.toMatchObject({ code: 1013, reason: 'cwa:redis', message: 'cwa:redis' })
    expect([made.letIn, made.logged]).toEqual([[], [['join-failed', logged]]])
  })

  test.each([
    ['who signed out', (fake: ReturnType<typeof fakeApi>) => fake.api.users['session=a'] = null],
    ['the API refuses', (fake: ReturnType<typeof fakeApi>) => fake.api.refuse['session=a'] = { all: 403 }],
    ['whose text is not there', (fake: ReturnType<typeof fakeApi>) => fake.api.refuse['session=a'] = { all: 404 }],
  ])('from someone %s is refused', async (_, given) => {
    const { fake, join } = world()
    given(fake)

    await expect(join()).rejects.not.toMatchObject({ reason: expect.anything() })
  })

  test('from an address the API refused too often is closed to try again later, never refused', async () => {
    const { fake, join } = world({ limit: 1 })
    fake.api.users['session=a'] = null
    await join().catch(() => {})
    fake.api.users['session=a'] = USER

    await expect(join()).rejects.toMatchObject({ reason: TRY_AGAIN_REASON })
  })
})

describe('a join\'s fresh editor ID, the first its token names', () => {
  test('is claimed for the window, and the others it names are not', async () => {
    const { join, claimed } = world()

    const person = await join('session=a', [pairOf(SCOPE, 7), pairOf(SCOPE, 8)].join(','))

    expect([person.fresh, claimed]).toEqual([7, [7]])
  })

  test('one already claimed is refused as an update the room would not take, so the window joins again with another, and nobody is let in', async () => {
    const { join, letIn } = world({ claim: () => false })

    await expect(join()).rejects.toMatchObject({ reason: UNAPPLIED_REASON })
    expect(letIn).toEqual([])
  })

  test('one whose grant does not verify is claimed for nobody', async () => {
    const { join, claimed } = world()

    const person = await join('session=a', [pairOf({ ...SCOPE, user: '/_api/_/users/session=b' }, 8), pairOf(SCOPE, 7)].join(','))

    expect([person.fresh, claimed]).toEqual([undefined, []])
  })
})

describe('someone the API refuses as they come back', () => {
  const WRITE = { kind: 'write', iri: LIVE, background: false, body: {} } as const

  async function leftTyping({ servers = ['a'], at = 'a' }: { servers?: string[], at?: string } = {}) {
    const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: {}, body: {} }))
    const relays = await createRelayWorld({ servers, fetch })
    const leaving = await relays.open({ server: at, cookie: 'session=a' })
    await relays.say({ type: 'owner', server: 'owner' }, 1)
    leaving.type('unsaved ')
    await relays.advance(0)
    leaving.close()
    await relays.advance(0)
    return { relays, leaving, fetch }
  }

  test('a window refused when it comes back lets go of the same person\'s leaving window on that server, so nothing more is saved as them', async () => {
    const { relays, leaving, fetch } = await leftTyping()
    let saving: Promise<Answer> | undefined
    const { fake, join } = world({ refused: (text, person) => {
      relays.relay().barred(text, person)
      saving = relays.relay().run(leaving.id, WRITE, 1)
    } })
    fake.api.refuse['session=a'] = { all: 403 }

    await join('session=a', '', roomAt(), SITE).catch(() => {})
    const answer = await saving!

    expect([answer.status, fetch.mock.calls.length, relays.of('refused').map(({ conn, undo }) => [conn, undo.length > 0])]).toEqual([MISDIRECTED, 0, [[leaving.id, true]]])
  })

  test('a window refused when it comes back lets go of the same person\'s leaving window on another server, so nothing more is saved as them', async () => {
    const { relays, leaving, fetch } = await leftTyping({ servers: ['a', 'b'], at: 'b' })
    const { fake, join } = world({ refused: (text, person) => relays.relay('a').barred(text, person) })
    fake.api.refuse['session=a'] = { all: 401 }

    await join('session=a', '', roomAt(), SITE).catch(() => {})
    await relays.advance(0)
    const answer = await relays.relay('b').run(leaving.id, WRITE, 1)

    expect([answer.status, fetch.mock.calls.length, relays.of('refused').map(({ conn, undo }) => [conn, undo.length > 0])]).toEqual([MISDIRECTED, 0, [[leaving.id, true]]])
  })

  test.each([
    ['a server error', { status: 502 }],
    ['no network', { status: new Error('down') }],
    ['too many failed joins from its address', { limit: 0 }],
  ])('a window that can\'t connect for another reason, here %s, leaves the same person\'s leaving window to be saved as them', async (_, given) => {
    const { relays, leaving, fetch } = await leftTyping()
    const { join } = world({ ...given, refused: (text, person) => relays.relay().barred(text, person) })

    await join('session=a', '', roomAt(), SITE).catch(() => {})
    await relays.advance(0)
    const answer = await relays.relay().run(leaving.id, WRITE, 1)

    expect([answer.status, fetch.mock.calls.length, relays.of('refused')]).toEqual([200, 1, []])
  })
})
