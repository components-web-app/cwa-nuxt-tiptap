import { describe, expect, test, vi } from 'vitest'
import type { $Fetch } from 'ofetch'
import { createCwaServerFetch } from '@cwa/nuxt/server'
import { createFieldApi, SERVER_CLIENT_ID } from './api'
import { retried } from '../text/shared-field'

const config = vi.hoisted(() => ({ cwa: { apiUrl: '' }, public: {} }))
vi.mock('nitropack/runtime', () => ({ useRuntimeConfig: () => config }))

function recording() {
  const calls: { cookie: string, path: string, options: Record<string, any> }[] = []
  const fetchFor = (cookie: string) => (async (path: string, options: Record<string, any> = {}) => {
    calls.push({ cookie, path, options })
    return { member: [{ '@id': '/_api/_/collaboration_states/1' }] }
  }) as unknown as $Fetch
  return { calls, api: createFieldApi(fetchFor) }
}

describe('the server\'s calls to the API', () => {
  test('are made with the fetch for the person\'s own cookie, naming the server as the writer', async () => {
    const { calls, api } = recording()
    await api.write('user=admin', '/_api/component/html_contents/1', 4, { html: '<p>Hi</p>' })

    expect(calls).toEqual([{ cookie: 'user=admin', path: '/_api/component/html_contents/1', options: { method: 'PATCH', headers: { 'content-type': 'application/merge-patch+json', 'if-match': '"4"', 'x-cwa-client-id': SERVER_CLIENT_ID }, body: { html: '<p>Hi</p>' }, retry: 0, timeout: 20_000 } }])
  })

  test('never write without the version last read, so a write is never unchecked: the API writes over anything when If-Match is missing', async () => {
    const { calls, api } = recording()

    await expect(api.write('user=admin', '/_api/component/html_contents/1', undefined, { html: '' })).rejects.toThrow()
    expect(calls).toEqual([])
  })

  test('refuse a write without a version once, not again and again, since reading the resource again gives no version either', async () => {
    const { api } = recording()

    const refused = await api.write('user=admin', '/_api/component/html_contents/1', undefined, { html: '' }).catch((error: unknown) => error)

    expect(retried(refused)).toBe(false)
  })

  test('carry the headers the site adds for the text\'s site on every call, beside the server\'s own', async () => {
    const calls: Record<string, any>[] = []
    const fetchFor = () => (async (_: string, options: Record<string, any> = {}) => {
      calls.push(options.headers)
      return { member: [] }
    }) as unknown as $Fetch
    let asked = 0
    const api = createFieldApi(fetchFor, async () => ({ 'x-site': `demo-${++asked}` }))
    await api.resource('user=admin', '/_api/component/html_contents/1')
    await api.write('user=admin', '/_api/component/html_contents/1', 4, { html: '' })
    await api.state('user=admin', '/_api/component/html_contents/1', 'html')
    await api.createState('user=admin', '/_api/component/html_contents/1', 'html', {})

    expect(calls).toEqual([
      { 'x-site': 'demo-1', 'x-cwa-background': '1' },
      { 'x-site': 'demo-2', 'content-type': 'application/merge-patch+json', 'if-match': '"4"', 'x-cwa-client-id': SERVER_CLIENT_ID },
      { 'x-site': 'demo-3', 'x-cwa-background': '1' },
      { 'x-site': 'demo-4', 'content-type': 'application/ld+json', 'x-cwa-client-id': SERVER_CLIENT_ID },
    ])
  })

  test('only a save counts as the person being active: reading and checking are marked as background', async () => {
    const { calls, api } = recording()
    await api.resource('user=admin', '/_api/component/html_contents/1')
    await api.state('user=admin', '/_api/component/html_contents/1', 'html')
    await api.write('user=admin', '/_api/component/html_contents/1', 4, { html: '' })
    await api.createState('user=admin', '/_api/component/html_contents/1', 'html', {})

    expect(calls.map(call => call.options.headers['x-cwa-background'])).toEqual(['1', '1', undefined, undefined])
  })

  test('ask for a page data\'s state as page data, and a component\'s as a component', async () => {
    const { calls, api } = recording()
    await api.state('user=admin', '/_api/page_data/1', 'title')
    await api.state('user=admin', '/_api/component/html_contents/1', 'html')

    expect(calls.map(call => [call.path, call.options.query])).toEqual([['/_/collaboration_states', { pageData: '/_api/page_data/1', field: 'title' }], ['/_/collaboration_states', { component: '/_api/component/html_contents/1', field: 'html' }]])
  })

  test.each([
    ['an API under a path, given IRIs that start with it', 'https://api.example.test/_api', '/_api/component/html_contents/1'],
    ['an API at the root of its address', 'https://api.example.test', '/component/html_contents/1'],
  ])('reach the IRI itself on %s', async (_, base, iri) => {
    const seen: string[] = []
    config.cwa.apiUrl = base
    vi.stubGlobal('fetch', async (request: Request | string) => {
      seen.push(String(request instanceof Request ? request.url : request))
      return new Response('{"member":[]}', { headers: { 'content-type': 'application/json' } })
    })
    const api = createFieldApi(cookie => createCwaServerFetch({ cookie }) as $Fetch)

    await api.resource('user=admin', iri)
    await api.state('user=admin', iri, 'html')

    expect(seen).toEqual([`https://api.example.test${iri}`, `${base}/_/collaboration_states?component=${encodeURIComponent(iri)}&field=html`])
  })
})
