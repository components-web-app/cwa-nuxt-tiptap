import { gunzipSync } from 'node:zlib'
import { describe, expect, test, vi } from 'vitest'
import { createRelayWrites, decompressRelay, MISDIRECTED } from './relay-write'
import type { HeldConnection, OwnerRequest } from './relay-write'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'

const API_URL = 'https://api.example.com'
const DRAFT = `${LIVE}-draft-1`

function held(more: Partial<HeldConnection> = {}): HeldConnection {
  return { id: 'conn-1', text: `${SITE}:${LIVE}#html`, published: LIVE, iri: LIVE, field: 'html', cookie: 'session=bob', canWrite: true, open: true, leaving: false, ...more }
}

function relay(connection: HeldConnection | undefined, answer: { status: number, headers: Record<string, string>, body: Record<string, unknown> } = { status: 200, headers: { 'etag': '"2"', 'set-cookie': 'session=new', 'x-powered-by': 'php' }, body: { '@id': LIVE, '_metadata': { version: 2 } } }) {
  const fetch = vi.fn(async (_url: string, _request: unknown) => answer)
  const writes = createRelayWrites({ apiUrl: API_URL, fetch, connection: () => connection, highestTerm: () => true })
  return { fetch, run: (request: Partial<OwnerRequest>) => writes.run('conn-1', { kind: 'write', iri: LIVE, background: false, body: { html: '<p>A</p>' }, ...request }, 1) }
}

function channels(site: OwnerSite) {
  const heard: { channel: string, raw: string }[] = []
  const client = site.redis.client('test:channels')
  client.on('message', (channel, raw) => heard.push({ channel, raw }))
  client.subscribe(`${SITE}:relay:a`, `${SITE}:relay:b`, `${SITE}:op:${LIVE}#html`)
  return heard
}

async function ready() {
  const site = await createOwnerSite()
  const alice = await site.open('a', 'session=alice')
  await site.advance(1000)
  const bob = await site.open('b', 'session=bob')
  await site.advance(1000)
  return { site, alice, bob, heard: channels(site) }
}

describe('writes through another server', () => {
  test('a write for a cookie held elsewhere goes on that relay\'s own channel only', async () => {
    const { site, bob, heard } = await ready()
    bob.type('bob')
    await site.advance(3000)
    const writes = heard.filter(({ raw }) => decompressRelay(raw)?.type === 'write')

    expect([writes.map(({ channel }) => channel), heard.filter(({ channel }) => channel.includes(':op:')).every(({ raw }) => !raw.includes('"write"'))]).toEqual([[`${SITE}:relay:b`], true])
  })

  test('a write crossing Redis is gzip-compressed', async () => {
    const { site, bob, heard } = await ready()
    bob.type('bob')
    await site.advance(3000)
    const raw = heard.find(({ channel }) => channel === `${SITE}:relay:b`)!.raw

    expect([() => JSON.parse(raw), JSON.parse(gunzipSync(Buffer.from(raw, 'base64')).toString()).type]).toEqual([expect.any(Function), 'write'])
    expect(() => JSON.parse(raw)).toThrow()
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
    const { site, alice, bob, heard } = await ready()
    bob.type('bob')
    await site.advance(3000)
    alice.type('alice')
    bob.close()
    await site.advance(3000)
    const texts = heard.map(({ raw }) => raw.startsWith('{') ? raw : gunzipSync(Buffer.from(raw, 'base64')).toString())
    const used = site.calls.map(({ server, request }) => [server, request.headers.cookie])

    expect([texts.length > 4, texts.some(text => text.includes('session=')), used.every(([server, cookie]) => cookie === `session=${server === 'a' ? 'alice' : 'bob'}`)]).toEqual([true, false, true])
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

  test('a relay runs a write only for a text the chosen connection has open with write access', async () => {
    expect([(await relay(held({ canWrite: false })).run({})).status, (await relay(undefined).run({})).status, (await relay(held()).run({})).status]).toEqual([MISDIRECTED, MISDIRECTED, 200])
  })

  test('a relay refuses a write whose iri isn\'t the connection\'s open text', async () => {
    const { fetch, run } = relay(held(), { status: 200, headers: {}, body: { '@id': LIVE, 'draftResource': DRAFT } })

    const other = await run({ iri: '/_api/component/html_contents/2' })
    const early = await run({ iri: DRAFT })
    await run({ kind: 'read', published: true })
    const learned = await run({ iri: DRAFT })

    expect([other.status, early.status, learned.status, fetch.mock.calls.map(([url]) => url)]).toEqual([MISDIRECTED, MISDIRECTED, 200, [`${API_URL}${LIVE}`, `${API_URL}${DRAFT}`]])
  })

  test('a relay that dies mid-write leaves a lost answer, settled by re-reading', async () => {
    const { site, bob } = await ready()
    site.fault(({ server, request }) => server === 'b' && request.method === 'PATCH', 'hang')
    bob.type('bob')
    await site.advance(1000)
    await site.crash('b')
    const from = site.calls.length
    await site.advance(30_000)
    const after = site.calls.slice(from)

    expect([after.slice(0, 2).map(({ request, url }) => `${request.method} ${url.includes('collaboration_states') ? 'row' : 'component'}`), after.every(({ server }) => server === 'a'), site.stored()]).toEqual([['GET row', 'GET component'], true, '<p>Start bob</p>'])
  })
})
