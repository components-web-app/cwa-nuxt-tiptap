// Loads a window's room on this server from its text's row, read as that window's person: the row of the version an admin's read resolves to, else the published one's, waited for while the owner writes the first, with the owners of its editor IDs put back in Redis, and a row on a gen below the one Redis remembers waited past: a room below the newer of the two learns it, a room above both is moved down to it, and a gen Redis cannot read closes the window to try again; and finds the newest gen a window's text is known at.
import { randomUUID } from 'node:crypto'
import type * as Y from 'yjs'
import type { onLoadDocumentPayload } from '@hocuspocus/server'
import { parseRoom } from '../../co-editing/room-name'
import type { StateBlobs } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import { API_ORIGIN } from '../saving/api'
import type { ApiFetch, Clock } from '../owner/ports'
import type { Relay } from '../relay/relay'
import type { Text } from '../owner/names'
import type { RowAuthors } from '../owner/row-authors'
import { closeError, SESSION_CLOSES } from './closes'
import { isPerson } from './sessions'
import type { Person } from './sessions'
import { STATES, stateOf } from '../saving/states'

const LOAD_TRIES = 50
export const LOAD_RETRY_MS = 200

async function rowOf(fetch: ApiFetch, blobs: StateBlobs, person: Person, iri: string): Promise<Row | undefined> {
  const answer = await fetch(`${API_ORIGIN}${STATES}`, { method: 'GET', headers: { 'cookie': person.cookie, 'x-cwa-background': '1' }, query: stateOf(iri, person.text.field) }).catch(() => undefined)
  return answer?.status === 200 ? readRow(((answer.body ?? {}) as { member?: unknown[] }).member?.[0], blobs.of(person.text)) : undefined
}

export async function newestGen(person: Person, { fetch, blobs, remembered }: { fetch: ApiFetch, blobs: StateBlobs, remembered: (text: Text) => Promise<number> }) {
  const [floor, ...rows] = await Promise.all([remembered(person.text), rowOf(fetch, blobs, person, person.iri), person.target === person.iri ? undefined : rowOf(fetch, blobs, person, person.target)])
  return Math.max(floor, ...rows.map(row => row?.gen ?? -1))
}

export function createLoad({ server, clock, blobs, owners, remembered, seeded = () => {}, siteOf }: { server: string, clock: Clock, blobs: StateBlobs, owners: (text: Text, gen: number) => RowAuthors, remembered: (text: Text) => Promise<number>, seeded?: (doc: Y.Doc, owners: Map<number, string>) => void, siteOf: (site: string) => Promise<{ relay: Relay, fetch: ApiFetch }> }) {
  const pause = () => new Promise(resolve => clock.after(LOAD_RETRY_MS, () => resolve(undefined)))

  return async function onLoadDocument({ documentName, context, document }: Pick<onLoadDocumentPayload, 'documentName' | 'context'> & { document?: Y.Doc }) {
    if (!isPerson(context)) {
      return undefined
    }
    const { relay, fetch } = await siteOf(context.site)
    const gen = parseRoom(documentName)?.gen ?? 0
    context.loader = `${server}:load:${randomUUID()}`
    await relay.join({ id: context.loader, text: context.text, iri: context.iri, room: documentName, cookie: context.cookie, canWrite: true })
    for (let tries = 1; ; tries++) {
      const floor = await remembered(context.text).catch(() => {
        relay.leave(context.loader!)
        throw closeError(SESSION_CLOSES.redis)
      })
      const row = (context.target !== context.iri ? await rowOf(fetch, blobs, context, context.target) : undefined) ?? await rowOf(fetch, blobs, context, context.iri)
      const known = Math.max(floor, row?.gen ?? -1)
      if (known > gen) {
        relay.learn(context.text, known)
        return undefined
      }
      if (known >= 0 && gen > known) {
        relay.moved(context.text, documentName, known)
        return undefined
      }
      if (row?.gen === gen) {
        const named = await owners(context.text, gen).restore(row.authors, row.y)
        document && seeded(document, named)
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
