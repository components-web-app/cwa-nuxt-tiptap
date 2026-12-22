// Talks to the API as the person whose cookies the server was given.
import type { $Fetch, FetchContext, FetchOptions } from 'ofetch'
import type { FieldApi } from './shared-field'

const STATES = '/_/collaboration_states'
// Named on every save the server makes, so each window hears of it as somebody else's.
export const SERVER_CLIENT_ID = '5cc57e6e-7c0a-4c1e-9c1e-0c0a00000001'

// An IRI already starts with the API's own path, which the API's address ends in.
function fromApiRoot(context: FetchContext) {
  const base = context.options.baseURL && new URL(context.options.baseURL)
  const prefix = base ? base.pathname.replace(/\/$/, '') : ''
  if (base && prefix && typeof context.request === 'string' && context.request.startsWith(`${prefix}/`)) {
    context.options.baseURL = base.origin
  }
}

const OPTIONS: FetchOptions<'json'> = { retry: 0, timeout: 20_000, onRequest: fromApiRoot }
// The API counts a person's requests as activity that keeps their session from ending while idle: only a save is theirs.
const BACKGROUND = { 'x-cwa-background': '1' }

export function createFieldApi(fetchFor: (cookie: string) => $Fetch, siteHeaders: () => Promise<Record<string, string>> = async () => ({})): FieldApi {
  const owner = (iri: string) => iri.includes('/page_data/') ? 'pageData' : 'component'
  const call = async (cookie: string, request: string, { headers, ...options }: FetchOptions<'json'> & { headers?: Record<string, string> }) => fetchFor(cookie)(request, { ...options, headers: { ...await siteHeaders(), ...headers }, ...OPTIONS })
  return {
    resource: (cookie, iri) => call(cookie, iri, { headers: BACKGROUND }),
    write: (cookie, iri, version, body) => call(cookie, iri, { method: 'PATCH', headers: { 'content-type': 'application/merge-patch+json', ...(version === undefined ? {} : { 'if-match': `"${version}"` }), 'x-cwa-client-id': SERVER_CLIENT_ID }, body }),
    state: async (cookie, iri, field) => (await call(cookie, STATES, { query: { [owner(iri)]: iri, field }, headers: BACKGROUND })).member?.[0],
    createState: (cookie, iri, field, body) => call(cookie, STATES, { method: 'POST', headers: { 'content-type': 'application/ld+json', 'x-cwa-client-id': SERVER_CLIENT_ID }, body: { [owner(iri)]: iri, field, ...body } }),
  }
}
