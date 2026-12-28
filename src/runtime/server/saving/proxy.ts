// Sends the owner's API requests out as a connection's person: run here for a connection on this server, or on that server's own relay channel, gzip-compressed and with the time that server has to answer, and answered as lost when no answer comes in time.
import { randomUUID } from 'node:crypto'
import type { Bus } from '../owner/bus'
import type { Clock } from '../owner/ports'
import { relayChannel } from '../owner/names'
import { compressRelay, decompressRelay } from '../linking/relay-write'
import type { Answer, OwnerRequest } from '../linking/relay-write'

export const ANSWER_MS = 10_000
const WITHIN_MS = ANSWER_MS - 2_000
export const LOST: Answer = { status: 0 }

export interface Holder { server: string, conn: string }

export async function createProxy({ bus, clock, site, server, local }: { bus: Bus, clock: Clock, site: string, server: string, local: (conn: string, request: OwnerRequest, term: number) => Promise<Answer> }) {
  const waiting = new Map<string, (answer: Answer) => void>()
  const stop = await bus.listen(relayChannel(site, server), (text) => {
    const message = decompressRelay(text)
    message?.type === 'written' && waiting.get(message.id)?.({ status: message.status, ...(message.etag && { etag: message.etag }), ...(message.body !== undefined && { body: message.body }) })
  })

  return {
    send(holder: Holder, request: OwnerRequest, term: number): Promise<Answer> {
      if (holder.server === server) {
        return local(holder.conn, request, term)
      }
      const id = randomUUID()
      return new Promise((resolve) => {
        const done = (answer: Answer) => {
          waiting.delete(id)
          cancel()
          resolve(answer)
        }
        const cancel = clock.after(ANSWER_MS, () => done(LOST))
        waiting.set(id, done)
        bus.publish(relayChannel(site, holder.server), compressRelay({ type: 'write', term, id, server, conn: holder.conn, ...request, within: WITHIN_MS })).then(sent => sent || done(LOST))
      })
    },
    stop,
  }
}

export type Proxy = Awaited<ReturnType<typeof createProxy>>
