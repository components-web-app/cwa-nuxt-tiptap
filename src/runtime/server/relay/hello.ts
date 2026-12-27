// A window's hello asked of its text's owner as an ask naming it, and the owner's answer passed to that window alone with the owner's term, or the window told the owner's gen and closed when its room is on another.
import type { Messages } from '../../co-editing/protocol'
import { genOf } from './lineage'

type Op = Messages['op']
type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never

export interface Asking { id: string, room: string, open: boolean }

export function createHellos({ server, send, tell, conn, learn, end }: {
  server: string
  send: (message: OpBody) => void
  tell: (conn: string, message: Messages['toWindow']) => void
  conn: (id: string) => Asking | undefined
  learn: (gen: number) => void
  end: (conn: string, gen: number) => void
}) {
  const asks = new Map<string, string>()
  let made = 0

  return {
    ask(from: Asking) {
      const id = `${server}:${from.id}:${++made}`
      asks.set(id, from.id)
      send({ type: 'ask', id, server, conn: from.id, room: from.room })
    },
    heard({ id, term, gen, ops, base, notice }: Extract<Op, { type: 'hello' }>) {
      const asked = asks.get(id)
      asks.delete(id)
      const window = asked === undefined ? undefined : conn(asked)
      if (!window?.open) {
        return
      }
      if (genOf(window.room) !== gen) {
        end(window.id, gen)
      }
      else {
        tell(window.id, { type: 'hello', gen, term, ops, base, ...(notice && { notice }) })
      }
      learn(gen)
    },
    gone(id: string) {
      asks.forEach((asked, ask) => asked === id && asks.delete(ask))
    },
  }
}
