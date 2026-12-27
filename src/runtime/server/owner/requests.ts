// Sends a text's owner's API requests through the people it may act as: one chosen holder, or the first that answers, noting who stops answering and whose connection closed.
import type { Answer, OwnerRequest } from '../linking/relay-write'
import { MISDIRECTED } from '../linking/relay-write'
import type { Holder, Proxy } from '../saving/proxy'
import type { People } from './people'

const closedAnswer = (answer: Answer) => (answer.body as { reason?: string } | undefined)?.reason === 'closed'

export function createRequests({ server, proxy, people, term, acting }: { server: string, proxy: Pick<Proxy, 'send'>, people: People, term: () => number, acting: () => boolean }) {
  async function as(build: OwnerRequest, holder: Holder): Promise<Answer> {
    const answer = await proxy.send(holder, build, term())
    answer.status === 0 && holder.server !== server ? people.unheard(holder) : people.heardFrom(holder.server)
    closedAnswer(answer) && people.closed(holder.conn)
    return answer
  }

  async function any(build: OwnerRequest): Promise<Answer> {
    let last: Answer = { status: MISDIRECTED }
    for (const holder of people.readers()) {
      if (!acting()) {
        return { status: 0 }
      }
      last = await as(build, holder)
      if (last.status !== MISDIRECTED && !(last.status === 0 && holder.server !== server)) {
        return last
      }
    }
    return last
  }

  return { as, any }
}
