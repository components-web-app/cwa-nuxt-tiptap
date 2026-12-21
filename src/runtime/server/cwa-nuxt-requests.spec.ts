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
})
