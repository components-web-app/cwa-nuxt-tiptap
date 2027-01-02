// The base rule at an unlock: the conflict message, its text read from the window's words from before the op with the held keys typed in, with the own words it lost that Keep mine puts back, or the caller's own message, or none, in its place, when the op's edit changed the room and the lock-time copy has own typing the room never got or own words that edit, or the op since it ran, removed that the op's save lacked, or own words its take-out removed; otherwise undo ends and the held keys go in; the same check, touching neither input nor undo, for an unlock whose lock the window never had, and for a hello whose op count says ops ran that the window never heard the end of, judging what the hello records each of them removed, or, when it lacks any, what its save deleted past the window's own last save, with Copy and Use theirs only; each check's ranges judged once only.
import type * as Y from 'yjs'
import type { Conflict, Hello, LockPorts, Seen } from './contracts'
import { opBetween, opChangeOf, opsUnheard } from './delete-sets'
import type { DeleteSet, OpChange } from './delete-sets'
import { shownLost } from './keep-onto'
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
  instead?: () => Lost | undefined
}

export interface Lost { conflict: Conflict, words: Y.Doc, lost?: DeleteSet, erased?: DeleteSet }

function lost(copy: Y.Doc, own: OwnChanges, ops: readonly OpChange[], held: LockPorts['held'], notice?: string): Lost {
  const shown = shownLost(own.beforeOp(ops, copy), own.lostBy(ops, copy))
  const { text, words, erased } = held(shown.words)
  return { conflict: { text, ...(notice && { notice }), ...(!shown.lost && { keepless: true }) }, words, ...(shown.lost && { lost: shown.lost, ...(erased && { erased }) }) }
}

export function afterOp({ copy, own, changed, sv, edit, base, prior, takeOut, also, ports, notice, instead }: AfterOpInput): Lost | undefined {
  const ops = [...also ?? [], opChangeOf({ edit, prior, base, takeOut })]
  const removed = changed && own.lostAt(sv, base, edit, copy, takeOut, ops)
  const shown = removed ? (instead ? instead() : lost(copy, own, ops, ports.held, notice)) : undefined
  changed && own.judged(ops, copy)
  if (shown) {
    ports.unlockInput(false)
    return shown
  }
  ports.clearUndo()
  ports.unlockInput(true)
  return undefined
}

export function afterUnheld({ copy, own, changed, edit, base, prior, takeOut, ports, notice }: Omit<AfterOpInput, 'sv' | 'also' | 'ports'> & { ports: Pick<LockPorts, 'held'> }): Lost | undefined {
  const ops = [opChangeOf({ edit, prior, base, takeOut })]
  const shown = changed && own.removedBy(ops, copy) ? lost(copy, own, ops, ports.held, notice) : undefined
  changed && own.judged(ops, copy)
  return shown
}

export function afterHello({ doc, own, seen, base, hello, ports }: { doc: Y.Doc, own: OwnChanges, seen: Seen | undefined, base: Uint8Array | undefined, hello: Hello, ports: Pick<LockPorts, 'held'> }): Lost | undefined {
  if (!seen || seen.gen !== hello.gen || hello.ops <= seen.ops) {
    return undefined
  }
  const recorded = opsUnheard(doc, doc, hello.ran ?? [], seen.ops, hello.ops)
  const ops = recorded ?? [opBetween(base, hello.base)]
  const shown = own.removedBy(ops, doc) ? lost(doc, own, ops, ports.held, hello.notice) : undefined
  own.judged(ops, doc)
  return shown && !recorded ? { conflict: { ...shown.conflict, keepless: true }, words: shown.words } : shown
}
