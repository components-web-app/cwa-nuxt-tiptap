// Talks to the API as the person whose cookies the server was given.
import type { $Fetch, FetchOptions } from 'ofetch'
import type { FieldApi } from '../text/shared-field'

const STATES = '/_/collaboration_states'
// Named on every save the server makes, so each window hears of it as somebody else's.
export const SERVER_CLIENT_ID = '5cc57e6e-7c0a-4c1e-9c1e-0c0a00000001'

const OPTIONS: FetchOptions<'json'> = { retry: 0, timeout: 20_000 }
// The API counts a person's requests as activity that keeps their session from ending while idle: only a save is theirs.
const BACKGROUND = { 'x-cwa-background': '1' }
const PUBLISHED = { published: 'true' }

export function createFieldApi(fetchFor: (cookie: string) => $Fetch, siteHeaders: () => Promise<Record<string, string>> = async () => ({})): FieldApi {
  const owner = (iri: string) => iri.includes('/page_data/') ? 'pageData' : 'component'
  const call = async (cookie: string, request: string, { headers, ...options }: FetchOptions<'json'> & { headers?: Record<string, string> }) => fetchFor(cookie)(request, { ...options, headers: { ...await siteHeaders(), ...headers }, ...OPTIONS })
  return {
    resource: (cookie, iri, { published } = {}) => call(cookie, iri, { headers: BACKGROUND, ...published && { query: PUBLISHED } }),
    async write(cookie, iri, version, body, { published } = {}) {
      if (version === undefined) {
        throw Object.assign(new Error(`No version to write ${iri} with`), { status: 428 })
      }
      return call(cookie, iri, { method: 'PATCH', ...published && { query: PUBLISHED }, headers: { 'content-type': 'application/merge-patch+json', 'if-match': `"${version}"`, 'x-cwa-client-id': SERVER_CLIENT_ID }, body })
    },
    state: async (cookie, iri, field) => (await call(cookie, STATES, { query: { [owner(iri)]: iri, field }, headers: BACKGROUND })).member?.[0],
    createState: (cookie, iri, field, body) => call(cookie, STATES, { method: 'POST', headers: { 'content-type': 'application/ld+json', 'x-cwa-client-id': SERVER_CLIENT_ID }, body: { [owner(iri)]: iri, field, ...body } }),
  }
}
