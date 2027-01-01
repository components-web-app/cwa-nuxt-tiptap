// Lets a window in by its cookie, with an inbox for what it sends: a room named for the site it reached and by its text's published IRI, a text the API lets that person edit, the user the API names them, as its own editor IDs those its token names whose grant verifies for that room and user, the first of them claimed as its fresh one, an address that failed to join too often refused first, a join the API refused told to the relay so that person's windows still leaving that text save nothing more as them, and a join the API could not answer for, or from an address turned away, closed to be tried again, logging why.
import type { onAuthenticatePayload } from '@hocuspocus/server'
import { parseRoom } from '../../co-editing/room-name'
import { personKey } from '../access/access'
import { pairsIn } from '../access/grants'
import type { Grants } from '../access/grants'
import { siteHost } from '../access/site-host'
import { isRefusal, Refused, refusalStatus, refusedByApi } from '../access/text-of'
import { JoinRefused } from '../access/join-throttle'
import type { TextAccess } from '../access/text-of'
import type { createJoinThrottle } from '../access/join-throttle'
import type { CollaborationLog } from '../collaboration-log'
import type { Text } from '../owner/names'
import { createInbox } from '../linking/inbox'
import { closeError, SESSION_CLOSES } from './closes'
import type { Person, Sent } from './sessions'

function causeOf(error: unknown) {
  const cause = error instanceof JoinRefused ? error.cause : error
  if (cause === undefined) {
    return 'throttled'
  }
  return cause instanceof Refused ? 'api' : cause instanceof Error ? cause.name : 'unknown'
}

export function createAuth({ textAccess, joins, letIn, known, log, grants, claim, refused, now = Date.now }: {
  textAccess: TextAccess
  joins: ReturnType<typeof createJoinThrottle>
  letIn: (person: Person) => void
  known: (key: string) => boolean
  log: CollaborationLog
  grants: Pick<Grants, 'verified'>
  claim: (id: number) => boolean
  refused: (text: Text, person: string) => void
  now?: () => number
}) {
  return async function onAuthenticate({ requestHeaders, documentName, context, token }: Pick<onAuthenticatePayload, 'requestHeaders' | 'documentName' | 'context' | 'token'>): Promise<Person> {
    const room = parseRoom(documentName)
    const pairs = pairsIn(token)
    const site = siteHost(requestHeaders)
    const cookie = requestHeaders.get('cookie') ?? ''
    const key = site && cookie ? personKey(site, cookie) : ''
    let person: Person
    try {
      person = await joins.join((context as { address?: string }).address ?? '', async () => {
        if (!room || !site || room.site.toLowerCase() !== site || !cookie || !pairs) {
          throw new Refused()
        }
        const { text, target, user } = await textAccess.editorOf(site, cookie, room.iri, room.field)
        const ids = grants.verified(pairs, { site, iri: room.iri, field: room.field, gen: room.gen, user }, now())
        return { id: '', key, user, cookie, site, text, iri: room.iri, room: documentName, target, ids, inbox: createInbox<Sent>() }
      }, known(key))
    }
    catch (error) {
      if (!isRefusal(error)) {
        log('join-failed', { status: refusalStatus(error), cause: causeOf(error) })
        throw closeError(SESSION_CLOSES.tryAgain)
      }
      log('refused', { status: refusalStatus(error) })
      refusedByApi(error) && refused({ site: site!, iri: room!.iri, field: room!.field }, key)
      throw error
    }
    const fresh = pairs![0]?.clientId
    if (fresh !== undefined && person.ids.has(fresh)) {
      if (!claim(fresh)) {
        log('refused', { status: 0 })
        throw closeError(SESSION_CLOSES.unapplied)
      }
      person.fresh = fresh
    }
    letIn(person)
    return person
  }
}
