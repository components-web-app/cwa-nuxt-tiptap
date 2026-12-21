import { afterEach, describe, expect, test, vi } from 'vitest'
import { createCwaServerFetch } from './cwa-nuxt-requests'

vi.mock('nitropack/runtime', () => ({ useRuntimeConfig: () => ({ cwa: { apiUrl: 'https://api.example.test/_api' }, public: { cwa: { apiUrl: 'https://public.example.test' } } }) }))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createCwaServerFetch until @cwa/nuxt has it', () => {
  test.each([
    ['with the person\'s cookie', { cookie: 'session=1' }, 'session=1'],
    ['with no cookie at all', {}, null],
  ])('calls the API at the server\'s address asking for JSON-LD, %s', async (_, options, cookie) => {
    const seen: { url: string, headers: Headers }[] = []
    vi.stubGlobal('fetch', vi.fn(async (request: Request | string, init?: RequestInit) => {
      seen.push({ url: String(request), headers: new Headers(init?.headers) })
      return new Response('{}', { headers: { 'content-type': 'application/json' } })
    }))

    await createCwaServerFetch(options)('/component/html_contents/1')

    expect([seen[0]!.url, seen[0]!.headers.get('accept'), seen[0]!.headers.get('cookie')]).toEqual(['https://api.example.test/_api/component/html_contents/1', 'application/ld+json,application/json', cookie])
  })

  test('takes an IRI that already starts with the API\'s path as it is', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (request: Request | string) => {
      seen.push(String(request))
      return new Response('{}', { headers: { 'content-type': 'application/json' } })
    }))

    await createCwaServerFetch({})('/_api/component/html_contents/1')
    await createCwaServerFetch({})('/_api/_/collaboration_states', { query: { field: 'html' } })

    expect(seen).toEqual(['https://api.example.test/_api/component/html_contents/1', 'https://api.example.test/_api/_/collaboration_states?field=html'])
  })
})
