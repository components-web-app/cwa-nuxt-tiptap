// Lets a window in by its cookie: a room named for the site it reached and by its text's published IRI, on a gen at most one above the newest its text is known at, a text the API lets that person edit, the user the API names them, the editor IDs its token names claimed for that user or the join refused as Redis lost when they cannot be, and an address that failed to join too often refused first.
import type { onAuthenticatePayload } from '@hocuspocus/server'
import { parseRoom } from '../../co-editing/room-name'
import { MAX_EDITOR_IDS, TAKEN_REASON } from '../../co-editing/shared-text'
import { personKey } from '../access/access'
import { siteHost } from '../access/site-host'
import { Refused } from '../access/text-of'
import type { TextAccess } from '../access/text-of'
import type { createJoinThrottle } from '../access/join-throttle'
import type { CollaborationLog } from '../collaboration-log'
import { closeError, SESSION_CLOSES } from './closes'
import type { Person } from './sessions'

const IDS = new RegExp(`^\\d{1,10}(?:,\\d{1,10}){0,${MAX_EDITOR_IDS - 1}}$`)

function idsIn(token: string) {
  const ids = IDS.test(token) ? token.split(',').map(Number) : []
  return ids.length && ids.every(id => id <= 0xFFFFFFFF) ? ids : undefined
}

async function withinGens(gen: number, newest: () => Promise<number>) {
  const known = await newest().catch(() => {
    throw closeError(SESSION_CLOSES.redis)
  })
  if (gen > Math.max(known, 0) + 1) {
    throw new Refused()
  }
}

export function createAuth({ textAccess, joins, letIn, known, log, claim, newestGen }: {
  textAccess: TextAccess
  joins: ReturnType<typeof createJoinThrottle>
  letIn: (person: Person) => void
  known: (key: string) => boolean
  log: CollaborationLog
  claim: (person: Person, ids: number[]) => Promise<boolean>
  newestGen: (person: Person) => Promise<number>
}) {
  return async function onAuthenticate({ requestHeaders, documentName, context, token }: Pick<onAuthenticatePayload, 'requestHeaders' | 'documentName' | 'context' | 'token'>): Promise<Person> {
    const room = parseRoom(documentName)
    const ids = idsIn(token)
    const site = siteHost(requestHeaders)
    const cookie = requestHeaders.get('cookie') ?? ''
    const key = site && cookie ? personKey(site, cookie) : ''
    try {
      const person: Person = await joins.join((context as { address?: string }).address ?? '', async () => {
        if (!room || !site || room.site.toLowerCase() !== site || !cookie || !ids) {
          throw new Refused()
        }
        const [{ text, target }, user] = await Promise.all([textAccess.textOf(site, cookie, room.iri, room.field), textAccess.userOf(site, cookie)])
        if (text.iri !== room.iri) {
          throw new Refused()
        }
        return { id: '', key, user, cookie, site, text, iri: room.iri, room: documentName, target }
      }, known(key))
      await withinGens(room!.gen, () => newestGen(person))
      const owns = await claim(person, ids ?? []).catch(() => {
        throw closeError(SESSION_CLOSES.redis)
      })
      if (!owns) {
        throw Object.assign(new Error('Taken'), { reason: TAKEN_REASON })
      }
      letIn(person)
      return person
    }
    catch (error) {
      log('refused', { status: ((error as { cause?: unknown }).cause as Refused | undefined)?.status ?? (error as Refused).status ?? 0 })
      throw error
    }
  }
}
