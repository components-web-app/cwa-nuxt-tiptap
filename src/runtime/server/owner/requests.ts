// Sends a text's owner's API requests through the people it may act as, noting who stops answering and closing for the whole owner a connection answered closed: a read through one chosen holder or the first that answers, and a write only through the API writes it makes.
import type { Answer, OwnerRequest, ReadRequest } from '../linking/relay-write'
import { MISDIRECTED } from '../linking/relay-write'
import { createApiWrites } from '../saving/api-writes'
import type { Holder, Proxy } from '../saving/proxy'
import type { People } from './people'

const closedAnswer = (answer: Answer) => (answer.body as { reason?: string } | undefined)?.reason === 'closed'

export function createRequests({ server, proxy, people, closed, term, acting }: { server: string, proxy: Pick<Proxy, 'send'>, people: Pick<People, 'readers' | 'heardFrom' | 'unheard'>, closed: (conn: string) => void, term: () => number, acting: () => boolean }) {
  async function send(build: OwnerRequest, holder: Holder): Promise<Answer> {
    const answer = await proxy.send(holder, build, term())
    answer.status === 0 && holder.server !== server ? people.unheard(holder) : people.heardFrom(holder.server)
    closedAnswer(answer) && closed(holder.conn)
    return answer
  }

  async function any(build: ReadRequest): Promise<Answer> {
    let last: Answer = { status: MISDIRECTED }
    for (const holder of people.readers()) {
      if (!acting()) {
        return { status: 0 }
      }
      last = await send(build, holder)
      if (last.status !== MISDIRECTED && !(last.status === 0 && holder.server !== server)) {
        return last
      }
    }
    return last
  }

  return {
    as: (build: ReadRequest, holder: Holder) => send(build, holder),
    any,
    writes: createApiWrites({ acting, send, readers: () => people.readers() }),
  }
}
