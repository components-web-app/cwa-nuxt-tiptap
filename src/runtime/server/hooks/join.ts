// Joins a window's session to its text on this server's relay once the guard lets it in and it is still open, as the person keyed by its socket, room and session and the user the API named them, under the editor IDs its grants verify, then keeps that relay on it and opens its inbox to the relay, logging its opening and a lost join by its window's tag, closed on a refusal or, closing the session to join again, a join the relay didn't take, and lets go of the holder its room's load used.
import type { Connection, connectedPayload } from '@hocuspocus/server'
import type { Relay } from '../relay/relay'
import { connTag } from '../collaboration-log'
import type { CollaborationLog } from '../collaboration-log'
import { SESSION_CLOSES } from './closes'
import type { SessionClose } from './closes'
import { isPerson, sessionIdOf } from './sessions'
import type { Sessions } from './sessions'

export function createJoin({ refusal, sessions, siteOf, log }: { refusal: (connection: Connection) => Promise<SessionClose | undefined>, sessions: Sessions, siteOf: (site: string) => Promise<{ relay: Relay }>, log: CollaborationLog }) {
  return async function connected({ connection, context, documentName }: Pick<connectedPayload, 'connection' | 'context' | 'documentName'>) {
    if (!isPerson(context)) {
      return
    }
    const { relay } = await siteOf(context.site)
    const refused = await refusal(connection) ?? (connection.document.hasConnection(connection) ? undefined : SESSION_CLOSES.closed)
    if (refused) {
      connection.close(refused)
      context.inbox?.close()
      context.loader && relay.leave(context.loader)
      return
    }
    context.id = sessionIdOf(connection)
    sessions.add(Object.assign(context, { relay }), connection)
    const id = context.id
    log('opened', { document: documentName, conn: connTag(id) })
    const { joined, lineage } = await relay.join({ id, text: context.text, iri: context.iri, room: documentName, doc: connection.document, ids: context.ids, cookie: context.cookie, user: context.user, canWrite: true })
    if (!joined && lineage === undefined) {
      log('join-lost', { document: documentName, conn: connTag(id) })
      context.inbox?.close()
      connection.close(SESSION_CLOSES.closed)
      context.loader && relay.leave(context.loader)
      context.loader = undefined
      return
    }
    context.inbox?.open(sent => 'message' in sent ? relay.heard(id, sent.message) : void relay.flush(id).then(sent.flushed))
    context.loader && relay.leave(context.loader)
    context.loader = undefined
  }
}
