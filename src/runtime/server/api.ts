// Talks to the API as the person whose cookies the server was given.
import { ofetch } from 'ofetch'
import type { FieldApi } from './shared-field'

const STATES = '/_/collaboration_states'
// Named on every save the server makes, so each window hears of it as somebody else's.
export const SERVER_CLIENT_ID = '5cc57e6e-7c0a-4c1e-9c1e-0c0a00000001'

export function createFieldApi(base: string): FieldApi {
  const prefix = new URL(base).pathname.replace(/\/$/, '')
  const path = (iri: string) => prefix && iri.startsWith(`${prefix}/`) ? iri.slice(prefix.length) : iri
  const fetch = ofetch.create({ baseURL: base, retry: 0, timeout: 20_000, headers: { 'accept': 'application/ld+json', 'x-cwa-client-id': SERVER_CLIENT_ID } })
  const owner = (iri: string) => iri.includes('/page_data/') ? 'pageData' : 'component'
  return {
    resource: (cookie, iri) => fetch(path(iri), { headers: { cookie } }),
    write: (cookie, iri, version, body) => fetch(path(iri), { method: 'PATCH', headers: { cookie, 'content-type': 'application/merge-patch+json', ...(version === undefined ? {} : { 'if-match': `"${version}"` }) }, body }),
    state: async (cookie, iri, field) => (await fetch(STATES, { headers: { cookie }, query: { [owner(iri)]: iri, field } })).member?.[0],
    createState: (cookie, iri, field, body) => fetch(STATES, { method: 'POST', headers: { cookie, 'content-type': 'application/ld+json' }, body: { [owner(iri)]: iri, field, ...body } }),
  }
}
