// A refused typist's undo, sent to the owner and again to each new owner, until an op locked after the refusal unlocks, and the windows refused or not confirmed while a save as them was out, and why, a refusal outranking any later reason, whose typing is taken out once that save's answer shows anything but stored.
import type { Messages, RefuseWhy } from '../../co-editing/protocol'

type Refused = Omit<Extract<Messages['op'], { type: 'refused' }>, 'term'>

export function createRefusals(send: (message: Refused) => void) {
  const kept = new Map<string, { message: Refused, before: Set<string> }>()
  const saving = new WeakMap<object, RefuseWhy>()

  return {
    add(message: Refused, locked: string[]) {
      message.undo.length && kept.set(message.conn, { message, before: new Set(locked) })
      send(message)
    },
    whileSaving(conn: object, why: RefuseWhy) {
      saving.get(conn) === 'refused' || saving.set(conn, why)
    },
    answered(conn: object, status: number) {
      const why = saving.get(conn)
      saving.delete(conn)
      return status < 200 || status >= 300 ? why : undefined
    },
    resend: () => kept.forEach(({ message }) => send(message)),
    unlocked(opId: string) {
      kept.forEach(({ before }, conn) => before.has(opId) || kept.delete(conn))
    },
  }
}
