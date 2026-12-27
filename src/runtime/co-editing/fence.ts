// The fence a session rejoins through: the join its editor was last built on, whose own changes each next join takes on, even one built without deciding, what the window last saw of the owner and its last save, and a rejoin's wait for the owner's hello before it builds, merges only its own words, or shows them in the conflict message, and then settles any Keep mine still pending against the fresh doc.
import * as Y from 'yjs'
import type { Conflict, Hello, Seen, TextSessionDeps } from './contracts'
import type { OpenJoin } from './join'
import { rejoin } from './rejoin'

export const HELLO_MS = 2000
const MERGED = Symbol('cwa:merged')

interface Waiting { join: OpenJoin, hello?: Hello, timedOut: boolean, changed: boolean, held: boolean, timer?: ReturnType<typeof setTimeout> }

export interface FenceDeps {
  deps: Pick<TextSessionDeps, 'build' | 'textOf' | 'ports'>
  show: (shown: Conflict, words: Y.Doc) => void
  notice: (text: string | undefined) => void
  release: (replay: boolean) => void
  lockedOn: (join: OpenJoin) => boolean
  keeps: { any: () => boolean, rejoined: (doc: Y.Doc) => void }
}

function copyOf(doc: Y.Doc) {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

export function useFence({ deps, show, notice, release, lockedOn, keeps }: FenceDeps) {
  let built: OpenJoin | undefined
  let carried: OpenJoin | undefined
  let seen: Seen | undefined
  let base: Uint8Array | undefined
  let waiting: Waiting | undefined

  function build(join: OpenJoin) {
    const before = built ?? carried
    if (before && before !== join) {
      join.own.adopt(before.own)
      before.own.stop()
    }
    carried = undefined
    built = join
    deps.build(join, deps.ports.focused())
  }

  function heard(hello: Hello, join: OpenJoin) {
    if (waiting?.join === join) {
      clearTimeout(waiting.timer)
      waiting.hello = hello
      return decide()
    }
    built?.text === join.text && seen && (hello.ops !== seen.ops || hello.gen !== seen.gen) && notice(hello.notice)
    seen = { gen: hello.gen, ops: hello.ops }
    base = hello.base
  }

  function decide() {
    const pending = waiting
    if (!pending || !pending.join.synced || (!pending.hello && !pending.timedOut) || lockedOn(pending.join) || !built) {
      return
    }
    waiting = undefined
    const { join, hello, held } = pending
    const own = built.own
    const old = held ? copyOf(built.doc) : built.doc
    const textOf = held ? deps.ports.heldText : deps.textOf
    const decided = rejoin({ old, own, seen, base, fresh: join.doc, hello, changed: pending.changed, textOf })
    decided.kind === 'merge' && Y.applyUpdate(join.doc, decided.update, MERGED)
    build(join)
    decided.kind === 'conflict' && show({ text: decided.text, ...(decided.notice && { notice: decided.notice }) }, old)
    keeps.rejoined(join.doc)
    hello && heard(hello, join)
    release(decided.kind !== 'conflict')
  }

  return {
    built: () => built,
    base: () => base,
    heard,
    forget() {
      ;(built ?? carried)?.own.stop()
      built = undefined
      carried = undefined
      seen = undefined
      base = undefined
      waiting && clearTimeout(waiting.timer)
      waiting = undefined
    },
    carry() {
      carried = built ?? carried
      built = undefined
      waiting && clearTimeout(waiting.timer)
      waiting = undefined
    },
    expect(join: OpenJoin, held: boolean) {
      waiting && clearTimeout(waiting.timer)
      waiting = built && built.text === join.text ? { join, timedOut: false, changed: false, held: held || waiting?.held === true } : undefined
    },
    synced(join: OpenJoin) {
      const pending = waiting?.join === join ? waiting : undefined
      if (pending && (built?.own.any() || keeps.any())) {
        pending.timer = setTimeout(() => {
          pending.timedOut = true
          decide()
        }, HELLO_MS)
        return
      }
      waiting = undefined
      build(join)
      lockedOn(join) || release(true)
    },
    saved(next: Uint8Array) {
      base = next
    },
    saw(unlock: { ops: number, base: Uint8Array }) {
      seen &&= { ...seen, ops: unlock.ops }
      base = unlock.base
    },
    unlocked(join: OpenJoin, unlock: { base: Uint8Array, notice?: string }) {
      if (waiting?.join !== join) {
        return false
      }
      waiting.changed = true
      waiting.held = true
      waiting.hello &&= { ...waiting.hello, base: unlock.base }
      unlock.notice && notice(unlock.notice)
      decide()
      return true
    },
  }
}
