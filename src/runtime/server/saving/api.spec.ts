import { describe, expect, test, vi } from 'vitest'
import type { $Fetch } from 'ofetch'
import { API_ORIGIN, createApiFetch, REQUEST_MS } from './api'

function fetching(answer: (path: string, options: Record<string, any>) => Promise<{ status: number, headers: Headers, _data?: unknown }>) {
  const made: { cookie: string, path: string, options: Record<string, any> }[] = []
  const fetchFor = (cookie: string) => ({ raw: (path: string, options: Record<string, any>) => {
    made.push({ cookie, path, options })
    return answer(path, options)
  } }) as unknown as $Fetch
  return { fetchFor, made }
}

describe('the API requests of the owner and the relays', () => {
  test('go out with the fetch for the person\'s own cookie, to the path only, with the site\'s headers beside the request\'s own', async () => {
    const { fetchFor, made } = fetching(async () => ({ status: 200, headers: new Headers({ etag: '"3"' }), _data: { '@id': '/component/1' } }))
    const fetch = createApiFetch(fetchFor, async () => ({ 'x-site': 'one' }))

    const answer = await fetch(`${API_ORIGIN}/component/1`, { method: 'PATCH', headers: { 'cookie': 'session=a', 'if-match': '"2"' }, query: { published: 'true' }, body: { html: '<p>A</p>' } })

    expect([answer, made.map(({ cookie, path, options }) => [cookie, path, options.method, options.headers, options.query, options.body])]).toEqual([
      { status: 200, headers: { etag: '"3"' }, body: { '@id': '/component/1' } },
      [['session=a', '/component/1', 'PATCH', { 'x-site': 'one', 'if-match': '"2"' }, { published: 'true' }, { html: '<p>A</p>' }]],
    ])
  })

  test('a refusal is answered with its status and body, never thrown', async () => {
    const { fetchFor } = fetching(async () => ({ status: 412, headers: new Headers(), _data: { '@id': '/component/1' } }))

    expect(await createApiFetch(fetchFor)(`${API_ORIGIN}/component/1`, { method: 'GET', headers: { cookie: 'session=a' } })).toEqual({ status: 412, headers: {}, body: { '@id': '/component/1' } })
  })

  test('a request is never retried, and is given up as lost after 10 s, so an owner never waits on it for ever', async () => {
    const { fetchFor, made } = fetching(async () => {
      throw new Error('timeout')
    })

    const answer = await createApiFetch(fetchFor)(`${API_ORIGIN}/component/1`, { method: 'GET', headers: { cookie: 'session=a' } })

    expect([answer, made[0]!.options.retry, made[0]!.options.timeout, REQUEST_MS, made[0]!.options.ignoreResponseError]).toEqual([{ status: 0, headers: {} }, 0, 10_000, 10_000, true])
  })

  test('the site\'s headers are asked for on each request', async () => {
    const { fetchFor } = fetching(async () => ({ status: 200, headers: new Headers() }))
    const siteHeaders = vi.fn(async () => ({}))
    const fetch = createApiFetch(fetchFor, siteHeaders)

    await fetch(`${API_ORIGIN}/a`, { method: 'GET', headers: {} })
    await fetch(`${API_ORIGIN}/b`, { method: 'GET', headers: {} })

    expect(siteHeaders).toHaveBeenCalledTimes(2)
  })
})
