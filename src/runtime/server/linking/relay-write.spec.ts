import { gunzipSync } from 'node:zlib'
import type { $Fetch } from 'ofetch'
import { describe, expect, test, vi } from 'vitest'
import { compressRelay, createRelayWrites, MISDIRECTED, serveRelayWrites } from './relay-write'
import type { HeldConnection, OwnerRequest } from './relay-write'
import { createBus } from '../owner/bus'
import { relayChannel } from '../owner/names'
import type { ApiFetch, ApiRequest, ApiResponse } from '../owner/ports'
import { API_ORIGIN, createApiFetch, REQUEST_MS } from '../saving/api'
import { STATES } from '../saving/states'
import { ANSWER_MS, createProxy, LOST } from '../saving/proxy'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createRelayWorld, LIVE, SITE } from '../../../../test/utils/relay-world'
import { BUNDLE_PRIVATE_KEY, readSigned } from '../../../../test/utils/contributors-keys'
import { createHash, createPrivateKey } from 'node:crypto'

const API_URL = 'https://api.example.com'
const DRAFT = `${LIVE}-draft-1`
const STATE_ROW = '/_/collaboration_states/7'

function held(more: Partial<HeldConnection> = {}): HeldConnection {
  return { id: 'conn-1', text: `${SITE}:${LIVE}#html`, published: LIVE, iri: LIVE, field: 'html', cookie: 'session=bob', user: '/_api/users/bob', canWrite: true, open: true, leaving: false, ...more }
}

function relay(connection: HeldConnection | undefined, answer: { status: number, headers: Record<string, string>, body: Record<string, unknown> } = { status: 200, headers: { 'etag': '"2"', 'set-cookie': 'session=new', 'x-powered-by': 'php' }, body: { '@id': LIVE, '_metadata': { version: 2 } } }) {
  const fetch = vi.fn(async (_url: string, _request: unknown) => answer)
  const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => connection, highestTerm: () => true })
  return { fetch, run: (request: Partial<OwnerRequest>) => writes.run('conn-1', { kind: 'write', iri: LIVE, background: false, body: { html: '<p>A</p>' }, ...request }, 1) }
}

async function ready() {
  const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: { etag: '"2"' }, body: { '@id': LIVE, '_metadata': { version: 2 } } }))
  const world = await createRelayWorld({ servers: ['b'], fetch })
  const bob = await world.open({ server: 'b', cookie: 'session=bob', user: '/_api/_/users/bob' })
  const heard: { channel: string, raw: string }[] = []
  const client = world.redis.client('test:channels')
  client.on('message', (channel, raw) => heard.push({ channel, raw }))
  await client.subscribe(relayChannel(SITE, 'a'), relayChannel(SITE, 'b'), `${SITE}:op:${LIVE}#html`)
  const ask = async () => {
    await world.redis.client('a:asks').publish(relayChannel(SITE, 'b'), compressRelay({ type: 'write', term: 1, id: 'w-1', server: 'a', conn: bob.id, kind: 'write', iri: LIVE, background: false, body: { html: '<p>B</p>' } }))
    await world.advance(0)
  }
  return { world, bob, heard, fetch, ask }
}

describe('writes through another server', () => {
  test('a relay answers a request under a term below the one it heard with that term, and one for a text it doesn\'t hold as refused, naming no term', async () => {
    const asked = (highestTerm: () => boolean | number) => createRelayWrites({ apiUrl: API_URL, fetch: vi.fn(), connection: () => held(), highestTerm }).run('conn-1', { kind: 'read', iri: LIVE, background: true }, 2)

    expect([await asked(() => 9), await asked(() => false)]).toEqual([{ status: MISDIRECTED, body: { reason: 'outranked', term: 9 } }, { status: MISDIRECTED, body: { reason: 'refused' } }])
  })

  test('a read asked under a term below the highest the relay heard for its text is answered outranked with that term, which it keeps', async () => {
    const { world, bob, heard, fetch } = await ready()
    await world.say({ type: 'owner', server: 'c' }, 9)
    const asked = async (term: number, id: string) => {
      await world.redis.client('a:asks').publish(relayChannel(SITE, 'b'), compressRelay({ type: 'write', term, id, server: 'a', conn: bob.id, kind: 'read', iri: LIVE, background: true }))
      await world.advance(0)
      const raw = heard.filter(({ channel }) => channel === relayChannel(SITE, 'a')).at(-1)!.raw
      const { status, body } = JSON.parse(gunzipSync(Buffer.from(raw, 'base64')).toString())
      return { status, body }
    }
    const reads = fetch.mock.calls.length

    expect([await asked(2, 'r-1'), await asked(5, 'r-2'), fetch.mock.calls.length - reads]).toEqual([{ status: MISDIRECTED, body: { reason: 'outranked', term: 9 } }, { status: MISDIRECTED, body: { reason: 'outranked', term: 9 } }, 0])
    expect((await asked(9, 'r-3')).status).toBe(200)
  })

  test('a write asked on a relay\'s own channel is run with its connection\'s cookie and answered on the asking server\'s channel only, gzip-compressed', async () => {
    const { heard, fetch, ask } = await ready()

    await ask()

    const answers = heard.filter(({ channel }) => channel === relayChannel(SITE, 'a'))
    expect([answers.length, fetch.mock.calls.map(([, request]) => request.headers.cookie), JSON.parse(gunzipSync(Buffer.from(answers[0]!.raw, 'base64')).toString()).type]).toEqual([1, ['session=bob'], 'written'])
    expect(() => JSON.parse(answers[0]!.raw)).toThrow()
  })

  test.each(['https://evil.example/_api/component/html_contents/1', '//evil.example/_api/component/html_contents/1'])('the relay builds the URL from its own site config, never from the message (%s)', async (iri) => {
    const { fetch, run } = relay(held({ iri, published: iri }))

    expect([(await run({ iri })).status, fetch.mock.calls.length]).toEqual([MISDIRECTED, 0])

    const ok = relay(held())
    await ok.run({})

    expect(ok.fetch.mock.calls[0]![0]).toBe(`${API_URL}${LIVE}`)
  })

  test('the relay answers only status, ETag and body; no Set-Cookie crosses Redis', async () => {
    const { run } = relay(held())

    expect(await run({})).toEqual({ status: 200, etag: '"2"', body: { '@id': LIVE, '_metadata': { version: 2 } } })
  })

  test('a cookie never leaves the server its connection is on', async () => {
    const { world, bob, heard, ask } = await ready()
    bob.type('bob')
    await world.advance(0)
    await ask()
    bob.close()
    await world.advance(0)
    const texts = heard.map(({ raw }) => raw.startsWith('{') ? raw : gunzipSync(Buffer.from(raw, 'base64')).toString())

    expect([texts.length > 2, texts.some(text => text.includes('session='))]).toEqual([true, false])
  })

  test('a relay refuses a write for a closed connection, except its one leaving save', async () => {
    const leaving = held({ open: false, leaving: true })
    const { fetch, run } = relay(leaving)

    const read = await run({ kind: 'read' })
    const first = await run({})
    const second = await run({})

    expect([read.status, first.status, second.status, fetch.mock.calls.length]).toEqual([MISDIRECTED, 200, MISDIRECTED, 1])
    expect((await relay(held({ open: false })).run({})).status).toBe(MISDIRECTED)
  })

  test.each([
    ['closes', { kind: 'write', iri: DRAFT }, (conn: HeldConnection) => Object.assign(conn, { open: false })],
    ['is dropped', { kind: 'write', iri: DRAFT }, () => undefined],
    ['closes, with its row still to be listed,', { kind: 'writeRow', iri: DRAFT, row: '/_/collaboration_states/7' }, (conn: HeldConnection) => Object.assign(conn, { open: false })],
  ] as const)('a connection that %s while its write is being vouched for sends nothing', async (_, request, change) => {
    let conn: HeldConnection | undefined = held()
    const fetch = vi.fn(async (url: string, _request: { method: string }) => {
      conn = conn && change(conn)
      return { status: 200, headers: {}, body: url.endsWith(LIVE) ? { '@id': LIVE, 'draftResource': DRAFT } : { member: [{ '@id': '/_/collaboration_states/7' }] } }
    })
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => conn, highestTerm: () => true })

    const answer = await writes.run('conn-1', { ...request, background: false, body: { html: '<p>A</p>' } }, 1)

    expect([answer, fetch.mock.calls.map(([url, { method }]) => [method, url.slice(API_URL.length)])]).toEqual([{ status: MISDIRECTED, body: { reason: 'closed' } }, [['GET', LIVE]]])
  })

  test('a leaving connection\'s one save goes once even when two are vouched for at once', async () => {
    const leaving = held({ open: false, leaving: true })
    const fetch = vi.fn(async (url: string, _request: { method: string }) => ({ status: 200, headers: {}, body: url.endsWith(LIVE) ? { '@id': LIVE, 'draftResource': DRAFT } : { '@id': DRAFT } }))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => leaving, highestTerm: () => true })
    const run = () => writes.run('conn-1', { kind: 'write', iri: DRAFT, background: false, body: { html: '<p>A</p>' } }, 1)

    const answers = await Promise.all([run(), run()])

    expect([answers.map(({ status }) => status), fetch.mock.calls.filter(([, { method }]) => method === 'PATCH').length]).toEqual([[200, MISDIRECTED], 1])
  })

  test('a relay runs a write only for a text the chosen connection has open with write access', async () => {
    expect([(await relay(held({ canWrite: false })).run({})).status, (await relay(undefined).run({})).status, (await relay(held()).run({})).status]).toEqual([MISDIRECTED, MISDIRECTED, 200])
  })

  test('a relay writes to an address it has not seen only once the API, read with that connection\'s cookie, names it as the text\'s draft, and answers any other as gone, writing nothing to it', async () => {
    const fetch = vi.fn(async (url: string, _request: { method: string, headers: Record<string, string> }) => ({ status: 200, headers: {}, body: url.endsWith(LIVE) ? { '@id': LIVE, 'draftResource': DRAFT } : { '@id': DRAFT } }))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => held(), highestTerm: () => true })
    const run = (iri: string) => writes.run('conn-1', { kind: 'write', iri, background: false, body: { html: '<p>A</p>' } }, 1)

    const other = await run('/_api/component/html_contents/2')
    const draft = await run(DRAFT)

    expect([other.status, draft.status, fetch.mock.calls.map(([url, request]) => [request.method, url.slice(API_URL.length), request.headers.cookie])]).toEqual([404, 200, [['GET', LIVE, 'session=bob'], ['PATCH', DRAFT, 'session=bob']]])
  })

  test('a relay asked to write to an address it has not seen, when the text\'s published version reads as gone, answers that it is gone and writes nothing', async () => {
    const fetch = vi.fn(async (_url: string, _request: { method: string }) => ({ status: 404, headers: {}, body: {} }))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => held(), highestTerm: () => true })

    const answer = await writes.run('conn-1', { kind: 'write', iri: DRAFT, background: false, body: { html: '<p>A</p>' } }, 1)

    expect([answer.status, fetch.mock.calls.map(([, request]) => request.method)]).toEqual([404, ['GET']])
  })

  test('a relay that can\'t read the text\'s published version, to vouch for an address it has not seen, writes nothing and says it was refused', async () => {
    const fetch = vi.fn(async (_url: string, _request: { method: string }) => ({ status: 503, headers: {}, body: {} }))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => held(), highestTerm: () => true })

    const answer = await writes.run('conn-1', { kind: 'write', iri: DRAFT, background: false, body: { html: '<p>A</p>' } }, 1)

    expect([answer.status, fetch.mock.calls.map(([, request]) => request.method)]).toEqual([MISDIRECTED, ['GET']])
  })

  test('a relay writes a state row it has not seen only once the API, read with that connection\'s cookie, lists it for the text', async () => {
    const ROW = '/_/collaboration_states/7'
    const fetch = vi.fn(async (_url: string, request: { method: string }) => ({ status: 200, headers: {}, body: request.method === 'GET' ? { member: [{ '@id': ROW }] } : { '@id': ROW } }))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => held(), highestTerm: () => true })
    const run = (row: string) => writes.run('conn-1', { kind: 'writeRow', iri: LIVE, row, background: false, body: { state: 's' } }, 1)

    const other = await run('/_/collaboration_states/8')
    const ours = await run(ROW)

    expect([other.status, ours.status, fetch.mock.calls.filter(([, request]) => request.method !== 'GET').map(([url]) => url.slice(API_URL.length))]).toEqual([MISDIRECTED, 200, [ROW]])
  })

  test('a relay never starts a request past the deadline its owner gave, and answers that it sent nothing', async () => {
    let now = 0
    const leaving = held({ open: false, leaving: true })
    const fetch = vi.fn(async (_url: string, _request: { method: string }) => {
      now += 7_600
      return { status: 200, headers: {}, body: { '@id': LIVE, 'draftResource': DRAFT } }
    })
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, now: () => now, connection: () => leaving, highestTerm: () => true })
    const run = () => writes.run('conn-1', { kind: 'write', iri: DRAFT, background: false, body: { html: '<p>A</p>' }, within: 8_000 }, 1)

    const late = await run()
    const again = await run()

    expect([late, again.status, fetch.mock.calls.map(([url, { method }]) => [method, url.slice(API_URL.length)])]).toEqual([{ status: MISDIRECTED, body: { reason: 'late' } }, 200, [['GET', LIVE], ['PATCH', DRAFT]]])
  })

  test('each call on the relay is given only the time left, and with too little left, none is made', async () => {
    let now = 0
    const timeouts: number[] = []
    const fetchFor = () => ({ raw: async (path: string, options: { timeout: number }) => {
      timeouts.push(options.timeout)
      now += 3_000
      return { status: 200, headers: new Headers(), _data: path === LIVE ? { '@id': LIVE, 'draftResource': DRAFT } : path === STATES ? { member: [{ '@id': STATE_ROW }] } : { '@id': path } }
    } }) as unknown as $Fetch
    const run = (within?: number, request: Partial<OwnerRequest> = {}) => createRelayWrites({ apiUrl: API_ORIGIN, fetch: createApiFetch(fetchFor), now: () => now, connection: () => held(), highestTerm: () => true })
      .run('conn-1', { kind: 'write', iri: DRAFT, background: false, body: { html: '<p>A</p>' }, ...(within !== undefined && { within }), ...request }, 1)

    const answers = [await run(8_000), await run(8_000, { kind: 'writeRow', iri: LIVE, row: STATE_ROW }), await run(30_000), await run(), await run(400)]

    expect([answers.map(({ status }) => status), answers[4], timeouts]).toEqual([[200, 200, 200, 200, MISDIRECTED], { status: MISDIRECTED, body: { reason: 'late' } }, [8_000, 5_000, 8_000, 5_000, REQUEST_MS, REQUEST_MS, REQUEST_MS, REQUEST_MS]])
  })

  test('the owner hears a remote write\'s answer before it stops waiting', async () => {
    const redis = createFakeRedis()
    const clock = createFakeClock(redis)
    const bus = (name: string) => createBus(redis.client(`${name}:commands`), redis.client(`${name}:subscriber`), clock)
    const fetch = vi.fn((_url: string, request: ApiRequest) => new Promise<ApiResponse>(resolve => request.method === 'GET'
      ? clock.after(3_000, () => resolve({ status: 200, headers: {}, body: { '@id': LIVE, 'draftResource': DRAFT } }))
      : clock.after(request.timeout ?? REQUEST_MS, () => resolve({ status: 0, headers: {} }))))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, now: clock.now, connection: () => held(), highestTerm: () => true })
    await serveRelayWrites({ bus: bus('b'), site: SITE, server: 'b', run: writes.run })
    const proxy = await createProxy({ bus: bus('a'), clock, site: SITE, server: 'a', local: async () => LOST })
    const start = clock.now()
    let heard: [unknown, number] | undefined

    proxy.send({ server: 'b', conn: 'conn-1' }, { kind: 'write', iri: DRAFT, background: false, body: { html: '<p>A</p>' } }, 1).then(answer => heard = [answer, clock.now() - start])
    await clock.advance(ANSWER_MS)

    expect([heard, fetch.mock.calls.map(([, { method }]) => method)]).toEqual([[{ status: 0 }, 8_000], ['GET', 'PATCH']])
  })
})

describe('a write naming who changed the text', () => {
  const key = createPrivateKey(BUNDLE_PRIVATE_KEY)
  const PEOPLE = ['/_api/users/ann', '/_api/users/bob']
  const BODY = { html: '<p>Ann and Bob</p>', collaborationStates: { html: { state: 'AQID', htmlHash: 'h', version: 2 } } }

  function signing({ withKey = true, now = 1_798_761_600_500 } = {}) {
    const fetch = vi.fn(async (url: string, _request: ApiRequest) => ({ status: 200, headers: { etag: '"4"' }, body: url.includes(STATES) ? { member: [{ '@id': STATE_ROW }] } : { '@id': DRAFT, '_metadata': { version: 4 } } }))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, ...(withKey && { contributorsKey: key }), now: () => now, connection: () => held({ iri: DRAFT }), highestTerm: () => true })
    const run = (request: Partial<OwnerRequest> = {}) => writes.run('conn-1', { kind: 'write', iri: DRAFT, published: true, ifMatch: '"3"', background: true, body: BODY, contributors: PEOPLE, ...request }, 1)
    const sent = () => fetch.mock.calls.filter(([, request]) => request.method !== 'GET').map(([url, request]) => ({ url, request }))
    return { run, sent }
  }

  test('carries X-CWA-Contributors, signed as the connection\'s user over the method, the path it is sent to, the exact body bytes and If-Match, verifying with the public key', async () => {
    const { run, sent } = signing()
    await run()
    const [{ url, request }] = sent() as [{ url: string, request: ApiRequest }]
    const read = readSigned(request.headers['x-cwa-contributors']!)

    expect([read.verifies, read.claims]).toEqual([true, {
      htm: 'PATCH',
      htu: new URL(url).pathname,
      body_sha256: createHash('sha256').update(request.body as string, 'utf8').digest('hex'),
      if_match: request.headers['if-match'],
      sub: '/_api/users/bob',
      contributors: PEOPLE,
      iat: 1_798_761_600,
      exp: 1_798_761_720,
    }])
    expect([new URL(url).pathname, request.headers['if-match']]).toEqual([DRAFT, '"3"'])
  })

  test('signs the path as it is sent, percent-encoded', async () => {
    const iri = '/_api/component/html_contents/café 1'
    const fetch = vi.fn(async (_url: string, _request: ApiRequest) => ({ status: 200, headers: {}, body: { '@id': iri } }))
    const writes = createRelayWrites({ apiUrl: API_URL, fetch, contributorsKey: key, connection: () => held({ iri, published: iri }), highestTerm: () => true })
    await writes.run('conn-1', { kind: 'write', iri, ifMatch: '"3"', background: true, body: BODY, contributors: PEOPLE }, 1)
    const [[url, request]] = fetch.mock.calls as [[string, ApiRequest]]

    expect([readSigned(request.headers['x-cwa-contributors']!).claims.htu, new URL(url).pathname]).toEqual(['/_api/component/html_contents/caf%C3%A9%201', '/_api/component/html_contents/caf%C3%A9%201'])
  })

  test('sends every write\'s body as the JSON text that is hashed, signed or not', async () => {
    const withKey = signing()
    const without = signing({ withKey: false })
    await withKey.run()
    await without.run()

    expect([withKey.sent()[0]!.request.body, without.sent()[0]!.request.body]).toEqual([JSON.stringify(BODY), JSON.stringify(BODY)])
  })

  test.each([
    ['a write naming nobody', { contributors: [] }, true],
    ['a write with no list', { contributors: undefined }, true],
    ['a row write', { kind: 'writeRow' as const, row: STATE_ROW }, true],
    ['a write from a server with no key', {}, false],
  ])('%s carries no header', async (_name, request, withKey) => {
    const { run, sent } = signing({ withKey })
    await run({ iri: LIVE, ...request })

    expect(sent().map(({ request }) => 'x-cwa-contributors' in request.headers)).toEqual([false])
  })

  test.each([
    ['more than 50 people', Array.from({ length: 51 }, (_, at) => `/_api/users/${at}`)],
    ['someone twice', ['/_api/users/ann', '/_api/users/ann']],
    ['a name that is no text', ['/_api/users/ann', 7]],
    ['an empty name', ['']],
  ])('a list naming %s is refused, unsent', async (_name, contributors) => {
    const { run, sent } = signing()

    expect([(await run({ contributors: contributors as string[] })).status, sent().length]).toEqual([MISDIRECTED, 0])
  })
})
