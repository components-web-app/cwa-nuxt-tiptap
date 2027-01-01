// Answers the plain request a socketless admin sends to start or finish an operation: only a publish, delete or restore is read from it, the open request is a connection of its own on the relay, as the user the API names them, whose start or done is heard once it has joined, a start never once its request is answered closed or timed out, a start is answered at go or fail, and a done once the operation unlocks.
import { roomName } from '../../co-editing/room-name'
import { decodeMessage, isCount } from '../../co-editing/protocol'
import type { Messages, Operation } from '../../co-editing/protocol'
import { createInbox } from '../linking/inbox'
import type { Text } from '../owner/names'
import type { Clock } from '../owner/ports'

const START_MS = 15_000
const DONE_MS = 30_000

type ToWindow = Messages['toWindow']

export type EntryBody = { type: 'start', opId: string, op: Operation, gen?: number } | { type: 'done', opId: string, ok: boolean, gen?: number }

export interface EntryRelay {
  join: (joining: { id: string, text: Text, iri: string, room: string, cookie: string, user: string, canWrite: boolean }) => Promise<unknown>
  heard: (id: string, message: Messages['fromWindow']) => void
  leave: (id: string) => void
}

export interface EntryRequest { text: Text, iri: string, cookie: string, user: string, body: EntryBody, closed: Promise<unknown> }

export type EntryAnswer = { go: true } | { done: true } | { fail: string }

export interface OpRequest { iri: string, field: string, body: EntryBody }

const ACTIONS: Operation['kind'][] = ['publish', 'delete', 'restore']

export function readOpRequest(request: unknown): OpRequest | undefined {
  const { iri, field, gen, body } = (request ?? {}) as Record<string, unknown>
  const message = decodeMessage('fromWindow', JSON.stringify(body ?? null))
  if (typeof iri !== 'string' || !iri.startsWith('/') || typeof field !== 'string' || !/^\w+$/.test(field) || !isCount(gen ?? 0)) {
    return undefined
  }
  const op = message?.type === 'start' ? message.op : undefined
  if (message?.type === 'start' && op && op.kind !== 'retired' && ACTIONS.includes(op.kind)) {
    return { iri, field, body: { ...message, op, gen: (gen ?? 0) as number } }
  }
  return message?.type === 'done' ? { iri, field, body: { ...message, gen: (gen ?? 0) as number } } : undefined
}

export function createOpEntry({ relay, clock, newId }: { relay: EntryRelay, clock: Clock, newId: () => string }) {
  const listening = new Map<string, (message: ToWindow) => void>()

  return {
    tell(conn: string, message: ToWindow) {
      const listener = listening.get(conn)
      listener?.(message)
      return !!listener
    },
    async handle({ text, iri, cookie, user, body, closed }: EntryRequest): Promise<EntryAnswer> {
      const id = newId()
      const room = roomName({ site: text.site, iri, field: text.field, gen: body.gen ?? 0 })
      const inbox = createInbox<Messages['fromWindow']>()
      const answer = new Promise<EntryAnswer>((resolve) => {
        const finish = (result: EntryAnswer) => {
          cancel()
          listening.delete(id)
          body.type === 'start' && inbox.close()
          resolve(result)
        }
        const cancel = clock.after(body.type === 'start' ? START_MS : DONE_MS, () => finish({ fail: 'timeout' }))
        listening.set(id, (message) => {
          if (!('opId' in message) || message.opId !== body.opId) {
            return
          }
          message.type === 'fail' && finish({ fail: message.reason })
          body.type === 'start' && message.type === 'go' && finish({ go: true })
          body.type === 'done' && message.type === 'unlock' && finish({ done: true })
        })
        closed.then(() => finish({ fail: 'closed' }), () => finish({ fail: 'closed' }))
      })
      inbox.put(body.type === 'start' ? { type: 'start', opId: body.opId, op: body.op } : { type: 'done', opId: body.opId, ok: body.ok })
      await relay.join({ id, text, iri, room, cookie, user, canWrite: true })
      inbox.open(message => relay.heard(id, message))
      const result = await answer
      relay.leave(id)
      return result
    },
  }
}
