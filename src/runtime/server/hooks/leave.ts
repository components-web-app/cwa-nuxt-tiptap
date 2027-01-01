// Lets a window's session go: its inbox closed, its fresh editor ID free, a take-out still owed for its person run first, out of the relay, logged by its window's tag, with typing it left unsaved handed to the owner to save as them, its person's access forgotten once none of their sessions is left, and its cookie dropped.
import type { onDisconnectPayload } from '@hocuspocus/server'
import type { Relay } from '../relay/relay'
import { connTag } from '../collaboration-log'
import type { CollaborationLog } from '../collaboration-log'
import { isPerson } from './sessions'
import type { Sessions } from './sessions'

export function createLeave({ sessions, siteOf, owed, forget, log }: { sessions: Sessions, siteOf: (site: string) => Promise<{ relay: Relay }>, owed: (key: string) => Promise<unknown>, forget: (key: string) => void, log: CollaborationLog }) {
  return async function onDisconnect({ context, documentName }: Pick<onDisconnectPayload, 'context' | 'documentName'>) {
    if (!isPerson(context)) {
      return
    }
    context.inbox?.close()
    context.fresh === undefined || sessions.release(context.fresh)
    const { relay } = await siteOf(context.site)
    context.loader && relay.leave(context.loader)
    if (context.id) {
      await owed(context.key)
      log('closed', { document: documentName, conn: connTag(context.id) })
      sessions.remove(context.id)
      relay.leave(context.id)
    }
    sessions.people().some(person => person.key === context.key) || forget(context.key)
    context.cookie = ''
  }
}
