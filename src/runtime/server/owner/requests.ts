// Sends a text's owner's API requests through the people it may act as, noting who stops answering and closing for the whole owner a connection answered closed: a read through one chosen holder or the first that answers, sent and its answer taken only while the term holds, and a write only through the API writes it makes.
import type { Answer, OwnerRequest, ReadRequest } from '../linking/relay-write'
import { MISDIRECTED } from '../linking/relay-write'
import { createApiWrites } from '../saving/api-writes'
import type { Holder, Proxy } from '../saving/proxy'
import type { OwnerTexts } from './core'
import type { People } from './people'
import type { Term } from './term'

const closedAnswer = (answer: Answer) => (answer.body as { reason?: string } | undefined)?.reason === 'closed'

export function createRequests({ server, proxy, people, closed, term, same }: { server: string, proxy: Pick<Proxy, 'send'>, people: Pick<People, 'readers' | 'heardFrom' | 'unheard'>, closed: (conn: string) => void, term: Pick<Term, 'term' | 'check' | 'answer'>, same: OwnerTexts['same'] }) {
  async function send(build: OwnerRequest, holder: Holder): Promise<Answer> {
    const answer = await proxy.send(holder, build, term.term)
    answer.status === 0 && holder.server !== server ? people.unheard(holder) : people.heardFrom(holder.server)
    closedAnswer(answer) && closed(holder.conn)
    return answer
  }

  function read(build: ReadRequest, holder: Holder): Promise<Answer> {
    term.check()
    return term.answer(send(build, holder))
  }

  async function any(build: ReadRequest): Promise<Answer> {
    let last: Answer = { status: MISDIRECTED }
    for (const holder of people.readers()) {
      last = await read(build, holder)
      if (last.status !== MISDIRECTED && !(last.status === 0 && holder.server !== server)) {
        return last
      }
    }
    return last
  }

  return {
    as: read,
    any,
    writes: createApiWrites({ term, send, readers: () => people.readers(), same }),
  }
}
