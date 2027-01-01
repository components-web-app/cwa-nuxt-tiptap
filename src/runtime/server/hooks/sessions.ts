// The windows' sessions this server holds, each by the person it is with the inbox that holds what its window sends until its join is in, the user the API names them, the relay its join took, the editor IDs its join's grants name as its own and the update the check last took from it, the fresh editor IDs joins hold until they leave, each claimed once and freed a minute on if its join was never held, closed as the relay or the guard asks with its close code and reason, or sent away as refused.
import type { Connection } from '@hocuspocus/server'
import type { Messages } from '../../co-editing/protocol'
import type { createInbox } from '../linking/inbox'
import type { Text } from '../owner/names'
import type { CloseWhy, Relay } from '../relay/relay'
import { refuse } from '../access/refuse'
import type { Accepted } from '../text/update-guard'
import { SESSION_CLOSES } from './closes'

export type Sent = { message: Messages['fromWindow'] } | { flushed: (saved: unknown) => void }

export interface Person { id: string, key: string, user: string, cookie: string, site: string, text: Text, iri: string, room: string, target: string, loader?: string, ids: ReadonlySet<number>, fresh?: number, accepted?: Accepted, inbox?: ReturnType<typeof createInbox<Sent>>, relay?: Relay }

export const isPerson = (context: unknown): context is Person => typeof (context as Person | undefined)?.key === 'string' && typeof (context as Person).site === 'string'

export const sessionIdOf = (connection: Pick<Connection, 'socketId' | 'sessionId' | 'document'>) => `${connection.socketId}:${connection.document.name}:${connection.sessionId}`

const CLAIM_MS = 60_000

export function createSessions({ now = Date.now }: { now?: () => number } = {}) {
  const connections = new Map<string, Connection>()
  const people = new Map<string, Person>()
  const claimed = new Map<number, number>()

  return {
    add(person: Person & { relay: Relay }, connection: Connection) {
      connections.set(person.id, connection)
      people.set(person.id, person)
    },
    remove(id: string) {
      connections.delete(id)
      people.delete(id)
    },
    connection: (id: string) => connections.get(id),
    person: (id: string) => people.get(id),
    people: () => [...people.values()],
    claim(id: number) {
      const at = now()
      claimed.forEach((until, held) => until <= at && claimed.delete(held))
      if (claimed.has(id) || [...people.values()].some(person => person.ids.has(id))) {
        return false
      }
      claimed.set(id, at + CLAIM_MS)
      return true
    },
    release: (id: number) => claimed.delete(id),
    close(id: string, why: CloseWhy) {
      const connection = connections.get(id)
      connection && (why === 'refused' ? refuse(connection) : connection.close(SESSION_CLOSES[why]))
    },
  }
}

export type Sessions = ReturnType<typeof createSessions>
