// Loads a window's room on this server from its text's row, read as that window's person once no compaction of it runs, for up to 10 s: the row of the version an admin's read resolves to, else the published one's, waited for while the owner writes the first, with a newer gen than the room's learned rather than loaded.
import { randomUUID } from 'node:crypto'
import type { onLoadDocumentPayload } from '@hocuspocus/server'
import { parseRoom } from '../../co-editing/room-name'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import { API_ORIGIN } from '../saving/api'
import { namesOf } from '../owner/names'
import type { ApiFetch, Clock, Redis } from '../owner/ports'
import type { Relay } from '../relay/relay'
import { isPerson } from './sessions'
import type { Person } from './sessions'

export const LOAD_TRIES = 50
export const LOAD_RETRY_MS = 200
export const COMPACTING_WAIT_MS = 10_000
const STATES = '/_/collaboration_states'
const ownerOf = (iri: string) => iri.includes('/page_data/') ? 'pageData' : 'component'

async function rowOf(fetch: ApiFetch, person: Person, iri: string): Promise<Row | undefined> {
  const answer = await fetch(`${API_ORIGIN}${STATES}`, { method: 'GET', headers: { 'cookie': person.cookie, 'x-cwa-background': '1' }, query: { [ownerOf(iri)]: iri, field: person.text.field } }).catch(() => undefined)
  return answer?.status === 200 ? readRow(((answer.body ?? {}) as { member?: unknown[] }).member?.[0]) : undefined
}

export function createLoad({ server, clock, redis, siteOf }: { server: string, clock: Clock, redis: Pick<Redis, 'get'>, siteOf: (site: string) => Promise<{ relay: Relay, fetch: ApiFetch }> }) {
  const pause = () => new Promise(resolve => clock.after(LOAD_RETRY_MS, () => resolve(undefined)))

  async function compacted(person: Person) {
    const until = clock.now() + COMPACTING_WAIT_MS
    while (clock.now() < until && await redis.get(namesOf(person.text).compacting).catch(() => null) !== null) {
      await pause()
    }
  }

  return async function onLoadDocument({ documentName, context }: Pick<onLoadDocumentPayload, 'documentName' | 'context'>) {
    if (!isPerson(context)) {
      return undefined
    }
    const { relay, fetch } = await siteOf(context.site)
    const gen = parseRoom(documentName)?.gen ?? 0
    context.loader = `${server}:load:${randomUUID()}`
    await relay.join({ id: context.loader, text: context.text, iri: context.iri, room: documentName, cookie: context.cookie, canWrite: true })
    await compacted(context)
    for (let tries = 1; ; tries++) {
      const row = (context.target !== context.iri ? await rowOf(fetch, context, context.target) : undefined) ?? await rowOf(fetch, context, context.iri)
      if (row && row.gen > gen) {
        relay.learn(context.text, row.gen)
        return undefined
      }
      if (row?.gen === gen) {
        return row.y
      }
      if (tries >= LOAD_TRIES) {
        relay.leave(context.loader)
        throw new Error(`${documentName} has no state yet`)
      }
      await pause()
    }
  }
}
