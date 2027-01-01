// A window's hello asked of its text's owner as an ask naming it and the ops it saw, asked again of each new owner until its answer is told, and the owner's answer, its save of the window's room kept as that room's newest, passed to that window alone once the room here holds the owner's room, or the window told the owner's gen and closed when its room is on another.
import type { Messages } from '../../co-editing/protocol'
import type * as Y from 'yjs'
import { createHelloGate } from './hello-gate'
import { genOf } from './lineage'

type Op = Messages['op']
type OpBody = Op extends infer M ? M extends Op ? Omit<M, 'term'> : never : never
type Ask = Extract<OpBody, { type: 'ask' }>

export interface Asking { id: string, room: string, open: boolean }

export function createHellos({ server, send, tell, conn, learn, end, docOf, flush, based }: {
  server: string
  send: (message: OpBody) => void
  tell: (conn: string, message: Messages['toWindow']) => void
  conn: (id: string) => Asking | undefined
  learn: (gen: number) => void
  end: (conn: string, gen: number) => void
  docOf: (room: string) => Y.Doc | undefined
  flush: (room: string) => Promise<void>
  based: (room: string, base: Uint8Array) => void
}) {
  const asks = new Map<string, Ask>()
  const gate = createHelloGate({ docOf, flush })
  let made = 0

  return {
    ask(from: Asking, after?: number) {
      const id = `${server}:${from.id}:${++made}`
      const message: Ask = { type: 'ask', id, server, conn: from.id, room: from.room, ...(after !== undefined && { after }) }
      asks.set(id, message)
      send(message)
    },
    resend() {
      asks.forEach(message => send(message))
    },
    heard({ id, gen, ops, base, holds, notice, noticeOp, deletes, ran }: Extract<Op, { type: 'hello' }>) {
      const asked = asks.get(id)?.conn
      const window = asked === undefined ? undefined : conn(asked)
      if (!window?.open) {
        asks.delete(id)
        return
      }
      if (genOf(window.room) !== gen) {
        asks.delete(id)
        end(window.id, gen)
      }
      else {
        based(window.room, base)
        gate.pass(window.id, window.room, holds, () => {
          asks.delete(id)
          tell(window.id, { type: 'hello', gen, ops, base, ...(notice && { notice }), ...(noticeOp && { noticeOp }), ...(deletes && { deletes }), ...(ran && { ran }) })
        })
      }
      learn(gen)
    },
    gone(id: string) {
      gate.drop(id)
      asks.forEach((asked, ask) => asked.conn === id && asks.delete(ask))
    },
  }
}
