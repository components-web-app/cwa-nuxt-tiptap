// Talks to the API as a person, by cookie, for the contract's checks of the rules the server relies on.
import type { $Fetch, FetchOptions } from 'ofetch'
import { SERVER_CLIENT_ID } from '../../src/runtime/server/saving/api'

type Item = Record<string, any>
type Version = { published?: boolean }

export interface FieldApi {
  resource: (cookie: string, iri: string, version?: Version) => Promise<Item>
  write: (cookie: string, iri: string, version: number | undefined, body: Record<string, unknown>, of?: Version) => Promise<Item>
  state: (cookie: string, iri: string, field: string) => Promise<Item | undefined>
  createState: (cookie: string, iri: string, field: string, body: Record<string, unknown>) => Promise<Item>
}

const STATES = '/_/collaboration_states'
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
