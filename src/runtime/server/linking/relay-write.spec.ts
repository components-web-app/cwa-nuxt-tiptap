import { gunzipSync } from 'node:zlib'
import { describe, expect, test, vi } from 'vitest'
import { compressRelay, createRelayWrites, MISDIRECTED } from './relay-write'
import type { HeldConnection, OwnerRequest } from './relay-write'
import { relayChannel } from '../owner/names'
import type { ApiFetch } from '../owner/ports'
import { createRelayWorld, LIVE, SITE } from '../../../../test/utils/relay-world'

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

async function ready() {
  const fetch = vi.fn<ApiFetch>(async () => ({ status: 200, headers: { etag: '"2"' }, body: { '@id': LIVE, '_metadata': { version: 2 } } }))
  const world = await createRelayWorld({ servers: ['b'], fetch })
  const bob = await world.open({ server: 'b', cookie: 'session=bob' })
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
})
