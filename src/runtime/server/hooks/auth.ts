// Lets a window in by its cookie: a room named for the site it reached and by its text's published IRI, a text the API lets that person edit, the user the API names them, as its own editor IDs those its token names whose grant verifies for that room and user, and an address that failed to join too often refused first.
import type { onAuthenticatePayload } from '@hocuspocus/server'
import { parseRoom } from '../../co-editing/room-name'
import { personKey } from '../access/access'
import { pairsIn } from '../access/grants'
import type { Grants } from '../access/grants'
import { siteHost } from '../access/site-host'
import { Refused } from '../access/text-of'
import type { TextAccess } from '../access/text-of'
import type { createJoinThrottle } from '../access/join-throttle'
import type { CollaborationLog } from '../collaboration-log'
import type { Person } from './sessions'

export function createAuth({ textAccess, joins, letIn, known, log, grants, now = Date.now }: {
  textAccess: TextAccess
  joins: ReturnType<typeof createJoinThrottle>
  letIn: (person: Person) => void
  known: (key: string) => boolean
  log: CollaborationLog
  grants: Pick<Grants, 'verified'>
  now?: () => number
}) {
  return async function onAuthenticate({ requestHeaders, documentName, context, token }: Pick<onAuthenticatePayload, 'requestHeaders' | 'documentName' | 'context' | 'token'>): Promise<Person> {
    const room = parseRoom(documentName)
    const pairs = pairsIn(token)
    const site = siteHost(requestHeaders)
    const cookie = requestHeaders.get('cookie') ?? ''
    const key = site && cookie ? personKey(site, cookie) : ''
    try {
      const person: Person = await joins.join((context as { address?: string }).address ?? '', async () => {
        if (!room || !site || room.site.toLowerCase() !== site || !cookie || !pairs) {
          throw new Refused()
        }
        const { text, target, user } = await textAccess.editorOf(site, cookie, room.iri, room.field)
        const ids = grants.verified(pairs, { site, iri: room.iri, field: room.field, gen: room.gen, user }, now())
        return { id: '', key, user, cookie, site, text, iri: room.iri, room: documentName, target, ids }
      }, known(key))
      letIn(person)
      return person
    }
    catch (error) {
      log('refused', { status: ((error as { cause?: unknown }).cause as Refused | undefined)?.status ?? (error as Refused).status ?? 0 })
      throw error
    }
  }
}
