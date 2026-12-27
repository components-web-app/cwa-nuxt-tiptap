// Asks the API, as the person who would edit it, whether they may edit a field's shared text, and which text an IRI names: its published IRI, and the version an admin's read of it resolves to.
import type { Text } from '../owner/names'
import type { ApiFetch } from '../owner/ports'
import { API_ORIGIN } from '../saving/api'

const STATES = '/_/collaboration_states'
const ownerOf = (iri: string) => iri.includes('/page_data/') ? 'pageData' : 'component'

export class Refused extends Error {
  constructor(public status?: number) {
    super('Refused')
  }
}

export function createTextAccess(fetchOf: (site: string) => Promise<ApiFetch>) {
  async function allowedStatus(site: string, cookie: string, iri: string, field: string) {
    const fetch = await fetchOf(site)
    return (await fetch(`${API_ORIGIN}${STATES}`, { method: 'GET', headers: { cookie, 'x-cwa-background': '1' }, query: { [ownerOf(iri)]: iri, field } })).status
  }

  return {
    allowedStatus,
    async textOf(site: string, cookie: string, iri: string, field: string): Promise<{ text: Text, target: string }> {
      const allowed = await allowedStatus(site, cookie, iri, field)
      if (allowed !== 200) {
        throw new Refused(allowed)
      }
      const answer = await (await fetchOf(site))(`${API_ORIGIN}${iri}`, { method: 'GET', headers: { cookie, 'x-cwa-background': '1' } })
      if (answer.status !== 200) {
        throw new Refused(answer.status)
      }
      const { publishedResource, '@id': id } = (answer.body ?? {}) as { 'publishedResource'?: unknown, '@id'?: unknown }
      return { text: { site, iri: typeof publishedResource === 'string' ? publishedResource : iri, field }, target: typeof id === 'string' ? id : iri }
    },
  }
}

export type TextAccess = ReturnType<typeof createTextAccess>
