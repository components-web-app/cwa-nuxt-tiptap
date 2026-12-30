// Asks the API, as the person who would edit it, whether they may edit a field's shared text, which text an IRI names: its published IRI, and the version an admin's read of it resolves to, which user they are, all of that for a text named by its published IRI, and whether a join that failed was refused by the API, never for its address failing too often, or met an API that could not answer, and whether the API itself refused the person.
import type { Text } from '../owner/names'
import type { ApiFetch } from '../owner/ports'
import { API_ORIGIN } from '../saving/api'
import { STATES, stateOf } from '../saving/states'
import { REFUSED } from './access'

export class Refused extends Error {
  constructor(public status?: number) {
    super('Refused')
  }
}

const REFUSALS = [401, 403, 404]

export const refusalStatus = (error: unknown) => ((error as { cause?: unknown } | undefined)?.cause as Refused | undefined)?.status ?? 0

export const refusedByApi = (error: unknown) => REFUSED.includes(refusalStatus(error))

export const refuses = (failure: unknown) => failure instanceof Refused && (failure.status === undefined || REFUSALS.includes(failure.status))

export const isRefusal = (error: unknown) => refuses((error as { cause?: unknown } | undefined)?.cause)

export function createTextAccess(fetchOf: (site: string) => Promise<ApiFetch>) {
  async function allowedStatus(site: string, cookie: string, iri: string, field: string) {
    const fetch = await fetchOf(site)
    return (await fetch(`${API_ORIGIN}${STATES}`, { method: 'GET', headers: { cookie, 'x-cwa-background': '1' }, query: stateOf(iri, field) })).status
  }

  async function userOf(site: string, cookie: string): Promise<string> {
    const answer = await (await fetchOf(site))(`${API_ORIGIN}/me`, { method: 'GET', headers: { cookie, 'x-cwa-background': '1' } })
    const user = (answer.body as { '@id'?: unknown } | undefined)?.['@id']
    if (answer.status !== 200 || typeof user !== 'string') {
      throw new Refused(answer.status)
    }
    return user
  }

  async function textOf(site: string, cookie: string, iri: string, field: string): Promise<{ text: Text, target: string }> {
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
  }

  return {
    allowedStatus,
    userOf,
    textOf,
    async editorOf(site: string, cookie: string, iri: string, field: string) {
      const [{ text, target }, user] = await Promise.all([textOf(site, cookie, iri, field), userOf(site, cookie)])
      if (text.iri !== iri) {
        throw new Refused()
      }
      return { text, target, user }
    },
  }
}

export type TextAccess = ReturnType<typeof createTextAccess>
