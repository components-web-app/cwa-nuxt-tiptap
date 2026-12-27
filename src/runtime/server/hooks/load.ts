// Loads a window's room on this server from its text's row, read as that window's person: the row of the version an admin's read resolves to, else the published one's only once the API answers that version has none, a read that fails read again, waited for while the owner writes the first, and a row on a gen below the one Redis remembers waited past: a room below the newer of the two learns it, a room above both is moved down to it, a gen Redis cannot read closes the window to try again, and a load the relay ends, as when the text is gone, closes the window as it was ended.
import { randomUUID } from 'node:crypto'
import type { onLoadDocumentPayload } from '@hocuspocus/server'
import { parseRoom } from '../../co-editing/room-name'
import type { StateBlobs } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import { API_ORIGIN } from '../saving/api'
import type { ApiFetch, Clock } from '../owner/ports'
import type { Relay } from '../relay/relay'
import type { Text } from '../owner/names'
import { closeError, SESSION_CLOSES } from './closes'
import type { SessionClose } from './closes'
import { isPerson } from './sessions'
import type { Person } from './sessions'
import { STATES, stateOf } from '../saving/states'

const LOAD_TRIES = 50
export const LOAD_RETRY_MS = 200

const UNKNOWN = Symbol('unknown')

async function rowOf(fetch: ApiFetch, blobs: StateBlobs, person: Person, iri: string): Promise<{ member: boolean, row: Row | undefined } | typeof UNKNOWN> {
  const answer = await fetch(`${API_ORIGIN}${STATES}`, { method: 'GET', headers: { 'cookie': person.cookie, 'x-cwa-background': '1' }, query: stateOf(iri, person.text.field) }).catch(() => undefined)
  if (answer?.status !== 200) {
    return UNKNOWN
  }
  const member = ((answer.body ?? {}) as { member?: unknown[] }).member?.[0]
  return { member: member !== undefined, row: readRow(member, blobs.of(person.text)) }
}

async function targetRow(fetch: ApiFetch, blobs: StateBlobs, person: Person) {
  const target = person.target !== person.iri ? await rowOf(fetch, blobs, person, person.target) : { member: false, row: undefined }
  return target === UNKNOWN || target.member ? target : rowOf(fetch, blobs, person, person.iri)
}

export function createLoad({ server, clock, blobs, remembered, siteOf }: { server: string, clock: Clock, blobs: StateBlobs, remembered: (text: Text) => Promise<number>, siteOf: (site: string) => Promise<{ relay: Relay, fetch: ApiFetch }> }) {
  return async function onLoadDocument({ documentName, context }: Pick<onLoadDocumentPayload, 'documentName' | 'context'>) {
    if (!isPerson(context)) {
      return undefined
    }
    const { relay, fetch } = await siteOf(context.site)
    const gen = parseRoom(documentName)?.gen ?? 0
    context.loader = `${server}:load:${randomUUID()}`
    let ended: SessionClose | undefined
    let wake = () => {}
    const pause = () => new Promise<void>((resolve) => {
      const waited = clock.after(LOAD_RETRY_MS, resolve)
      wake = () => {
        waited()
        resolve()
      }
    })
    await relay.join({ id: context.loader, text: context.text, iri: context.iri, room: documentName, cookie: context.cookie, canWrite: true, ended: (why) => {
      ended = why === 'refused' ? SESSION_CLOSES.closed : SESSION_CLOSES[why]
      wake()
    } })
    for (let tries = 1; ; tries++) {
      const floor = await remembered(context.text).catch(() => {
        relay.leave(context.loader!)
        throw closeError(SESSION_CLOSES.redis)
      })
      const read = await targetRow(fetch, blobs, context)
      if (ended) {
        relay.leave(context.loader)
        throw closeError(ended)
      }
      const row = read === UNKNOWN ? undefined : read.row
      const known = Math.max(floor, row?.gen ?? -1)
      if (known > gen) {
        relay.learn(context.text, known)
        return undefined
      }
      if (read !== UNKNOWN && known >= 0 && gen > known) {
        relay.moved(context.text, documentName, known)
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
