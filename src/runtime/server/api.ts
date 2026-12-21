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

export function createFieldApi(fetchFor: (cookie: string) => $Fetch): FieldApi {
  const owner = (iri: string) => iri.includes('/page_data/') ? 'pageData' : 'component'
  return {
    resource: (cookie, iri) => fetchFor(cookie)(iri, OPTIONS),
    write: (cookie, iri, version, body) => fetchFor(cookie)(iri, { method: 'PATCH', headers: { 'content-type': 'application/merge-patch+json', ...(version === undefined ? {} : { 'if-match': `"${version}"` }), 'x-cwa-client-id': SERVER_CLIENT_ID }, body, ...OPTIONS }),
    state: async (cookie, iri, field) => (await fetchFor(cookie)(STATES, { query: { [owner(iri)]: iri, field }, ...OPTIONS })).member?.[0],
    createState: (cookie, iri, field, body) => fetchFor(cookie)(STATES, { method: 'POST', headers: { 'content-type': 'application/ld+json', 'x-cwa-client-id': SERVER_CLIENT_ID }, body: { [owner(iri)]: iri, field, ...body }, ...OPTIONS }),
  }
}
