// A refused typist's undo, sent to the owner and again to each new owner, until an op locked after the refusal unlocks.
import type { Messages } from '../../co-editing/protocol'

type Refused = Omit<Extract<Messages['op'], { type: 'refused' }>, 'term'>

export function createRefusals(send: (message: Refused) => void) {
  const kept = new Map<string, { message: Refused, before: Set<string> }>()

  return {
    add(message: Refused, locked: string[]) {
      message.undo.length && kept.set(message.conn, { message, before: new Set(locked) })
      send(message)
    },
    resend: () => kept.forEach(({ message }) => send(message)),
    unlocked(opId: string) {
      kept.forEach(({ before }, conn) => before.has(opId) || kept.delete(conn))
    },
  }
}
