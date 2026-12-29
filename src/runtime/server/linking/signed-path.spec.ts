import { createHash, createPrivateKey } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { $Fetch } from 'ofetch'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { createCwaServerFetch } from '@cwa/nuxt/server'
import { createRelayWrites } from './relay-write'
import type { HeldConnection } from './relay-write'
import { API_ORIGIN, createApiFetch } from '../saving/api'
import { BUNDLE_PRIVATE_KEY, readSigned } from '../../../../test/utils/contributors-keys'

const config = vi.hoisted(() => ({ apiUrl: '' }))

vi.mock('nitropack/runtime', () => ({ useRuntimeConfig: () => ({ cwa: { apiUrl: config.apiUrl }, public: { cwa: {} } }) }))

const heard: { path: string, header?: string, body: Buffer }[] = []
const listener = createServer((request, response) => {
  const chunks: Buffer[] = []
  request.on('data', chunk => chunks.push(chunk))
  request.on('end', () => {
    heard.push({ path: request.url ?? '', header: request.headers['x-cwa-contributors'] as string | undefined, body: Buffer.concat(chunks) })
    response.writeHead(200, { 'content-type': 'application/ld+json', 'etag': '"4"' })
    response.end(JSON.stringify({ '@id': request.url?.split('?')[0], '_metadata': { version: 4 } }))
  })
})
let origin = ''

beforeAll(async () => {
  await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`
})

afterAll(() => new Promise<void>(resolve => listener.close(() => resolve())))

describe('the path a signed write names', () => {
  test.each([['no API path prefix', '', ''], ['/api', '/api', '/api'], ['/api/', '/api/', '/api']])('is the path the module\'s server fetch sends the write to, with %s', async (_name, prefix, iriPrefix) => {
    config.apiUrl = `${origin}${prefix}`
    heard.length = 0
    const iri = `${iriPrefix}/component/html_contents/1`
    const held: HeldConnection = { id: 'conn-1', text: `site.test:${iri}#html`, published: iri, iri, field: 'html', cookie: 'session=bob', user: `${iriPrefix}/users/bob`, canWrite: true, open: true, leaving: false }
    const writes = createRelayWrites({ apiUrl: API_ORIGIN, fetch: createApiFetch(cookie => createCwaServerFetch({ cookie }) as $Fetch), contributorsKey: createPrivateKey(BUNDLE_PRIVATE_KEY), connection: () => held, highestTerm: () => true })

    const answer = await writes.run('conn-1', { kind: 'write', iri, published: true, ifMatch: '"3"', background: false, body: { html: '<p>Café</p>' }, contributors: [held.user] }, 1)
    const [sent] = heard as [typeof heard[number]]
    const { verifies, claims } = readSigned(sent.header!)

    expect([answer.status, verifies, claims.htu, sent.path.split('?')[0], claims.body_sha256]).toEqual([200, true, iri, iri, createHash('sha256').update(sent.body).digest('hex')])
  })
})
