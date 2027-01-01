// Lets each window's session in once across every server, by a Redis key it sets only if none is there, and drops every message of a session with no id, one seen before, or one the server has closed.
import type { Connection, Extension } from '@hocuspocus/server'
import type { Redis } from '../owner/ports'
import { closeError, SESSION_CLOSES } from './closes'
import type { SessionClose } from './closes'

export const SESSION_MS = 3_600_000

const siteIn = (context: unknown) => (context as { site?: unknown } | undefined)?.site

export function createJoinGuard({ redis }: { redis: Pick<Redis, 'set'> }) {
  const admitted = new WeakMap<Connection, Promise<SessionClose | undefined>>()

  function admit(connection: Connection) {
    let known = admitted.get(connection)
    if (!known) {
      const site = siteIn(connection.context)
      known = !connection.sessionId || typeof site !== 'string'
        ? Promise.resolve(SESSION_CLOSES.plain)
        : redis.set(`${site}:session:${connection.sessionId}`, '1', 'PX', SESSION_MS, 'NX').then(set => set === 'OK' ? undefined : SESSION_CLOSES.seen, () => SESSION_CLOSES.tryAgain)
      admitted.set(connection, known)
    }
    return known
  }

  async function refusal(connection: Connection) {
    return await admit(connection) ?? (connection.document.hasConnection(connection) ? undefined : SESSION_CLOSES.closed)
  }

  const extension: Extension = {
    priority: 1000,
    async beforeHandleMessage({ connection }) {
      const refused = await refusal(connection)
      if (refused) {
        throw closeError(refused)
      }
    },
  }

  return { extension, refusal }
}
