// Lets a window in by its cookie: a room named for the site it reached and by its text's published IRI, a text the API lets that person edit, the user the API names them, and an address that failed to join too often refused first.
import type { onAuthenticatePayload } from '@hocuspocus/server'
import { parseRoom } from '../../co-editing/room-name'
import { personKey } from '../access/access'
import { siteHost } from '../access/site-host'
import { Refused } from '../access/text-of'
import type { TextAccess } from '../access/text-of'
import type { createJoinThrottle } from '../access/join-throttle'
import type { CollaborationLog } from '../collaboration-log'
import type { Person } from './sessions'

export function createAuth({ textAccess, joins, letIn, known, log }: {
  textAccess: TextAccess
  joins: ReturnType<typeof createJoinThrottle>
  letIn: (person: Person) => void
  known: (key: string) => boolean
  log: CollaborationLog
}) {
  return async function onAuthenticate({ requestHeaders, documentName, context }: Pick<onAuthenticatePayload, 'requestHeaders' | 'documentName' | 'context'>): Promise<Person> {
    const room = parseRoom(documentName)
    const site = siteHost(requestHeaders)
    const cookie = requestHeaders.get('cookie') ?? ''
    const key = site && cookie ? personKey(site, cookie) : ''
    try {
      return await joins.join((context as { address?: string }).address ?? '', async () => {
        if (!room || !site || room.site.toLowerCase() !== site || !cookie) {
          throw new Refused()
        }
        const [{ text, target }, user] = await Promise.all([textAccess.textOf(site, cookie, room.iri, room.field), textAccess.userOf(site, cookie)])
        if (text.iri !== room.iri) {
          throw new Refused()
        }
        const person: Person = { id: '', key, user, cookie, site, text, iri: room.iri, room: documentName, target }
        letIn(person)
        return person
      }, known(key))
    }
    catch (error) {
      log('refused', { status: ((error as { cause?: unknown }).cause as Refused | undefined)?.status ?? (error as Refused).status ?? 0 })
      throw error
    }
  }
}
