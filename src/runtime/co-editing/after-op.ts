// The base rule at an unlock: the conflict message, with the held keys and the window's words from before the op, when the op's edit changed the room and the lock-time copy has own typing the room never got or own words that edit, or the op since it ran, removed that the op's save lacked, or own words its take-out removed; otherwise undo ends and the held keys go in; and the same check, touching neither input nor undo, for an unlock whose lock the window never had.
import type * as Y from 'yjs'
import type { Conflict, LockPorts } from './contracts'
import { opChangeOf } from './delete-sets'
import type { OpChange } from './delete-sets'
import type { OwnChanges } from './own-changes'

export interface AfterOpInput {
  copy: Y.Doc
  own: OwnChanges
  changed: boolean
  sv: Uint8Array
  edit: Uint8Array
  base: Uint8Array
  prior: Uint8Array
  takeOut?: Uint8Array
  also?: readonly OpChange[]
  ports: LockPorts
  notice?: string
}

export interface Lost { conflict: Conflict, words: Y.Doc }

function lost(copy: Y.Doc, own: OwnChanges, ops: readonly OpChange[], heldText: (copy: Y.Doc) => string, notice?: string): Lost {
  const words = own.beforeOp(ops, copy)
  return { conflict: { text: heldText(words), ...(notice && { notice }) }, words }
}

export function afterOp({ copy, own, changed, sv, edit, base, prior, takeOut, also, ports, notice }: AfterOpInput): Lost | undefined {
  const ops = [...also ?? [], opChangeOf({ edit, prior, base, takeOut })]
  if (changed && own.lostAt(sv, base, edit, copy, takeOut, ops)) {
    const shown = lost(copy, own, ops, ports.heldText, notice)
    ports.unlockInput(false)
    return shown
  }
  ports.clearUndo()
  ports.unlockInput(true)
  return undefined
}

export function afterUnheld({ copy, own, changed, edit, base, prior, takeOut, ports, notice }: Omit<AfterOpInput, 'sv' | 'also' | 'ports'> & { ports: Pick<LockPorts, 'heldText'> }): Lost | undefined {
  const ops = [opChangeOf({ edit, prior, base, takeOut })]
  return changed && own.removedBy(ops, copy) ? lost(copy, own, ops, ports.heldText, notice) : undefined
}
