// Sends the owner's and the relays' API requests as the person whose cookie each carries, through the module's server fetch with the site's own headers, and gives a request up as lost after the time it is given, or 10 s.
import type { $Fetch } from 'ofetch'
import type { ApiFetch, ApiResponse } from '../owner/ports'

// Named on every save the server makes, so each window hears of it as somebody else's.
export const SERVER_CLIENT_ID = '5cc57e6e-7c0a-4c1e-9c1e-0c0a00000001'
// The relays build each request's URL on this origin and send only its path, which the module's fetch sends to the API.
export const API_ORIGIN = 'https://cwa-api.invalid'
export const REQUEST_MS = 10_000

export function createApiFetch(fetchFor: (cookie: string) => $Fetch, siteHeaders: () => Promise<Record<string, string>> = async () => ({})): ApiFetch {
  return async (url, { method, headers: { cookie = '', ...headers }, query, body, timeout }): Promise<ApiResponse> => {
    try {
      const response = await fetchFor(cookie).raw(new URL(url).pathname, { method, headers: { ...await siteHeaders(), ...headers }, query, body: body as never, retry: 0, timeout: timeout ?? REQUEST_MS, ignoreResponseError: true })
      const etag = response.headers.get('etag')
      return { status: response.status, headers: etag ? { etag } : {}, body: response._data }
    }
    catch {
      return { status: 0, headers: {} }
    }
  }
}
