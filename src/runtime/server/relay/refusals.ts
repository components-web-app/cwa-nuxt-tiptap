// A refused typist's undo, sent to the owner and again to each new owner, until an op locked after the refusal unlocks, and the windows refused while a save as them was out, whose typing is taken out once that save's answer shows anything but stored.
import type { Messages } from '../../co-editing/protocol'

type Refused = Omit<Extract<Messages['op'], { type: 'refused' }>, 'term'>

export function createRefusals(send: (message: Refused) => void) {
  const kept = new Map<string, { message: Refused, before: Set<string> }>()
  const saving = new WeakSet<object>()

  return {
    add(message: Refused, locked: string[]) {
      message.undo.length && kept.set(message.conn, { message, before: new Set(locked) })
      send(message)
    },
    whileSaving: (conn: object) => saving.add(conn),
    answered: (conn: object, status: number) => saving.delete(conn) && (status < 200 || status >= 300),
    resend: () => kept.forEach(({ message }) => send(message)),
    unlocked(opId: string) {
      kept.forEach(({ before }, conn) => before.has(opId) || kept.delete(conn))
    },
  }
}
