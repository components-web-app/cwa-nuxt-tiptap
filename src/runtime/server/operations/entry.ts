// Answers the plain request a socketless admin sends to start or finish an operation: the open request is a connection of its own on the relay, a start is answered at go or fail, and a done once the operation unlocks.
import { roomName } from '../../co-editing/room-name'
import type { Messages, Operation } from '../../co-editing/protocol'
import type { Text } from '../owning/names'
import type { Clock } from '../owning/ports'
import type { Relay } from '../owning/relay'

export const START_MS = 15_000
export const DONE_MS = 30_000

type ToWindow = Messages['toWindow']

export type EntryBody = { type: 'start', opId: string, op: Operation, epoch?: number } | { type: 'done', opId: string, ok: boolean, epoch?: number }

export interface EntryRequest { text: Text, iri: string, cookie: string, body: EntryBody, closed: Promise<unknown> }

export type EntryAnswer = { go: true } | { done: true } | { fail: string }

export function createOpEntry({ relay, clock, newId }: { relay: Pick<Relay, 'join' | 'heard' | 'leave'>, clock: Clock, newId: () => string }) {
  const listening = new Map<string, (message: ToWindow) => void>()

  return {
    tell(conn: string, message: ToWindow) {
      const listener = listening.get(conn)
      listener?.(message)
      return !!listener
    },
    async handle({ text, iri, cookie, body, closed }: EntryRequest): Promise<EntryAnswer> {
      const id = newId()
      const room = roomName({ site: text.site, iri, field: text.field, epoch: body.epoch ?? 0 })
      const answer = new Promise<EntryAnswer>((resolve) => {
        const finish = (result: EntryAnswer) => {
          cancel()
          listening.delete(id)
          resolve(result)
        }
        const cancel = clock.after(body.type === 'start' ? START_MS : DONE_MS, () => finish({ fail: 'timeout' }))
        listening.set(id, (message) => {
          if (body.type === 'done' && message.type === 'ended') {
            finish({ done: true })
          }
          if (!('opId' in message) || message.opId !== body.opId) {
            return
          }
          message.type === 'fail' && finish({ fail: message.reason })
          body.type === 'start' && message.type === 'go' && finish({ go: true })
          body.type === 'done' && message.type === 'unlock' && finish({ done: true })
        })
        closed.then(() => finish({ fail: 'closed' }), () => finish({ fail: 'closed' }))
      })
      await relay.join({ id, text, iri, room, cookie, canWrite: true })
      relay.heard(id, body.type === 'start' ? { type: 'start', opId: body.opId, op: body.op } : { type: 'done', opId: body.opId, ok: body.ok })
      const result = await answer
      relay.leave(id)
      return result
    },
  }
}
