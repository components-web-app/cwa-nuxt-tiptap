// The base rule at an unlock: the conflict message, with the held keys, when the op's edit changed the room and the lock-time copy has own typing the room never got or own unsaved words that edit removed, or own words its take-out removed; otherwise undo ends and the held keys go in.
import type * as Y from 'yjs'
import type { Conflict, LockPorts } from './contracts'
import type { OwnChanges } from './own-changes'

export interface AfterOpInput {
  copy: Y.Doc
  own: OwnChanges
  changed: boolean
  sv: Uint8Array
  edit: Uint8Array
  base: Uint8Array
  takeOut?: Uint8Array
  ports: LockPorts
  notice?: string
}

export function afterOp({ copy, own, changed, sv, edit, base, takeOut, ports, notice }: AfterOpInput): Conflict | undefined {
  if (changed && own.lostAt(sv, base, edit, copy, takeOut)) {
    const text = ports.heldText(copy)
    ports.unlockInput(false)
    return { text, ...(notice && { notice }) }
  }
  ports.clearUndo()
  ports.unlockInput(true)
  return undefined
}
