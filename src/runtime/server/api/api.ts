// The one way the server reaches the API: as one person, by their cookie, with the site's own headers.
import type { $Fetch } from 'ofetch'

export interface CwaCollaborationRequest { host: string, headers: Record<string, string> }

export interface ApiAnswer { status: number, body?: any }

export interface ApiRequest { method?: 'GET' | 'PATCH', query?: Record<string, string>, body?: unknown, ifMatch?: string }

export interface ApiOptions {
  fetchFor: (cookie: string) => $Fetch
  siteHeaders?: (host: string) => Promise<Record<string, string>>
}

const TIMEOUT = 10_000
export const STATES = '/_/collaboration_states'
export const SERVER_CLIENT_ID = '5cc57e6e-7c0a-4c1e-9c1e-0c0a00000001'

export class Api {
  constructor(private readonly options: ApiOptions) {}

  async request(host: string, cookie: string, path: string, { method = 'GET', query, body, ifMatch }: ApiRequest = {}): Promise<ApiAnswer> {
    const headers: Record<string, string> = {
      ...await this.options.siteHeaders?.(host),
      'cookie': cookie,
      'x-cwa-background': '1',
      'x-cwa-client-id': SERVER_CLIENT_ID,
      ...(ifMatch && { 'if-match': ifMatch }),
      ...(method === 'PATCH' && { 'content-type': 'application/merge-patch+json' }),
    }
    try {
      const response = await this.options.fetchFor(cookie).raw(path, { method, headers, query, body: body as never, retry: 0, timeout: TIMEOUT, ignoreResponseError: true })
      return { status: response.status, body: response._data }
    }
    catch {
      return { status: 0 }
    }
  }
}
