// Decides what a window does with its old doc once a fresh join has synced: build on the fresh doc, merge only its own changes into it, never what the old doc can't place, or show its words in the conflict message, judging a new gen only against the window's own last base, and counting own words the last unlock's take-out removed and own words ops the window never checked removed that each op's save lacked.
import * as Y from 'yjs'
import type { Hello, Rejoined, Seen } from './contracts'
import { anyDeleted } from './delete-sets'
import type { OpChange } from './delete-sets'
import type { OwnChanges } from './own-changes'
import { dropWaiting } from './waiting'

export interface RejoinInput {
  old: Y.Doc
  own: OwnChanges
  seen: Seen | undefined
  base: Uint8Array | undefined
  fresh: Y.Doc
  hello: Hello | undefined
  changed?: boolean
  takeOut?: Uint8Array
  ops?: readonly OpChange[]
  textOf: (doc: Y.Doc) => string
}

const EMPTY = Y.encodeSnapshot(Y.emptySnapshot)

function unchanged(seen: Seen | undefined, hello: Hello | undefined) {
  return !!seen && !!hello && seen.gen === hello.gen && seen.ops === hello.ops
}

function covers(fresh: Y.Doc, old: Y.Doc, own: OwnChanges) {
  const items = [...Y.decodeStateVector(Y.encodeStateVector(old))].every(([client, clock]) => own.clients.has(client) || Y.getState(fresh.store, client) >= clock)
  const freshDeletes = Y.snapshot(fresh).ds
  return items && !anyDeleted(Y.snapshot(old).ds, id => !own.isOwnDelete(id) && !Y.isDeleted(freshDeletes, id))
}

export function rejoin({ old, own, seen, base, fresh, hello, changed = false, takeOut, ops = [], textOf }: RejoinInput): Rejoined {
  const lineageKept = !seen || !hello || seen.gen === hello.gen
  if (!own.pastBase((lineageKept && hello?.base) || base || EMPTY, base ?? EMPTY, old, takeOut) && !own.removedBy(ops, old)) {
    return { kind: 'build' }
  }
  if (!changed && unchanged(seen, hello) && covers(fresh, old, own) && !own.removedIn(fresh, old)) {
    dropWaiting(old)
    return { kind: 'merge', update: Y.encodeStateAsUpdate(old, Y.encodeStateVector(fresh)) }
  }
  return { kind: 'conflict', text: textOf(old), ...(hello?.notice && { notice: hello.notice }) }
}
