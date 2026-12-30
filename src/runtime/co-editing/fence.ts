// The fence a session rejoins through: the join its editor was last built on, or the record of unsaved words an earlier session of its person on its text left in the tab, its person being the one the server last said the cookie names, every record of anyone else dropped, and what it was built on dropped unshown when the cookie came to name someone else, whose own changes each next join takes on, even one built without deciding, what the window last saw of the owner, a hello that says an op ran it never heard the end of checked against its words as that op's unlock would be, its last save, the last unlock's take-out and the ops whose deletes it hasn't checked its words against, an unlock's save taken as that only once the window checked its words against the op's edit, the lock-time copy of a join that ended locked, which a rejoin decides on, a rejoin's wait for the owner's hello before it builds, taking no save heard meanwhile as its last and counting an op unlocked meanwhile, merges only its own words, or shows them in the conflict message as they were before those ops, or, after a Delete it learned of only then on the same history, never merges and shows only its own changes put onto the fresh doc, counting own words the Delete removed past its save as ones that can't go in, with Use theirs and Copy only when any of them can't go in as typed, and then settles any Keep mine still pending against the fresh doc, works out again on its text as it is now a whole text a Delete ran since, and the record it leaves in the tab when it ends with words unsaved.
import * as Y from 'yjs'
import type { Conflict, Hello, Seen, TextSessionDeps } from './contracts'
import type { Offer } from './conflict'
import { afterHello } from './after-op'
import { copyOf } from './copy'
import { opChangeOf, opUnheard } from './delete-sets'
import type { OpChange } from './delete-sets'
import type { OpenJoin } from './join'
import type { OwnChanges } from './own-changes'
import { rebase } from './rebase'
import { rejoin } from './rejoin'
import { keepRecord, keepRecordsOf, takeRecord } from './socket'

export const HELLO_MS = 2000
export const EMPTY = Y.encodeSnapshot(Y.emptySnapshot)
const MERGED = Symbol('cwa:merged')

type Built = Pick<OpenJoin, 'text' | 'doc' | 'own'>

interface Waiting { join: OpenJoin, hello?: Hello, timedOut: boolean, changed: boolean, held: boolean, timer?: ReturnType<typeof setTimeout> }

export interface FenceDeps {
  deps: Pick<TextSessionDeps, 'build' | 'textOf' | 'ports'>
  show: (shown: Conflict, words: Y.Doc, kept?: Pick<Offer, 'onto' | 'own'>) => void
  notice: (text: string | undefined) => void
  release: (replay: boolean) => void
  lockedOn: (join: OpenJoin) => boolean
  keeps: { any: () => boolean, rejoined: (doc: Y.Doc) => void }
  deleted: (notice: string | undefined) => void
  deletion: { by: () => { notice?: string } | undefined, taken: () => void }
}

interface Ours { last: Y.Doc, fresh: Y.Doc, own: OwnChanges, ops: readonly OpChange[], held: boolean, notice: string | undefined }

export function useFence({ deps, show, notice, release, lockedOn, keeps, deleted, deletion }: FenceDeps) {
  let built: Built | undefined
  let carried: Built | undefined
  let seen: Seen | undefined
  let base: Uint8Array | undefined
  let takeOut: Uint8Array | undefined
  let waiting: Waiting | undefined
  let user: string | undefined
  let lockedCopy: Y.Doc | undefined
  let missed: OpChange[] = []

  function build(join: OpenJoin) {
    const before = built ?? carried
    if (before && before !== join) {
      join.own.adopt(before.own)
      before.own.stop()
    }
    carried = undefined
    lockedCopy = undefined
    built = join
    deps.build(join, deps.ports.focused())
  }

  function restore(text: string, person: string) {
    const record = takeRecord(person, text)
    if (record) {
      built = { text, doc: record.doc, own: record.own }
      seen = record.seen
      base = record.base
    }
  }

  function heard(hello: Hello, join: OpenJoin, check = true) {
    const before = seen?.gen === hello.gen ? seen.ops : undefined
    const missed = before === undefined ? undefined : hello.deletes?.findLast(one => one.ops > before)
    missed && deleted(missed.notice)
    if (waiting?.join === join) {
      clearTimeout(waiting.timer)
      waiting.hello = hello
      return decide()
    }
    const shown = check && built?.text === join.text ? afterHello({ doc: built.doc, own: built.own, seen, base, hello, ports: deps.ports }) : undefined
    shown ? show(shown.conflict, shown.words) : built?.text === join.text && seen && (hello.ops !== seen.ops || hello.gen !== seen.gen) && notice(hello.notice)
    seen = { gen: hello.gen, ops: hello.ops }
    base = hello.base
  }

  function offerOf({ last, fresh, own, ops, held, notice }: Ours): Offer | undefined {
    const based = rebase({ last, fresh, own, ops })
    if (!based.own && !based.unplaced) {
      return undefined
    }
    const from = based.unplaced ? last : based.onto
    const { text, words, typed } = held ? deps.ports.held(from) : { text: deps.textOf(from), words: from, typed: false }
    const shown = { text, ...(notice && { notice }) }
    if (based.unplaced) {
      return { shown: { ...shown, keepless: true }, words }
    }
    return { shown, words, own: based.own, ...(typed && { onto: Y.encodeSnapshot(Y.snapshot(based.onto)) }) }
  }

  function decideDeleted(pending: Waiting, by: { notice?: string }) {
    const { join, hello, held } = pending
    const own = built!.own
    const last = held ? copyOf(lockedCopy ?? built!.doc) : built!.doc
    const before = seen?.gen === hello?.gen ? seen?.ops : undefined
    const unheard = before === undefined ? [] : (hello?.deletes ?? []).flatMap(one => one.ops > before && one.saved ? [opUnheard(last, join.doc, { saved: one.saved, removed: one.removed })] : [])
    const offer = offerOf({ last, fresh: join.doc, own, ops: [...missed, ...unheard], held, notice: by.notice })
    offer && own.shownIn(join.doc, last)
    missed = []
    build(join)
    hello && heard(hello, join, false)
    offer && deletion.taken()
    offer && show(offer.shown, offer.words, offer)
    keeps.rejoined(join.doc)
    release(!offer)
  }

  function decide() {
    const pending = waiting
    if (!pending || !pending.join.synced || (!pending.hello && !pending.timedOut) || lockedOn(pending.join) || !built) {
      return
    }
    waiting = undefined
    const by = deletion.by()
    if (by && (!pending.hello || !seen || pending.hello.gen === seen.gen)) {
      return decideDeleted(pending, by)
    }
    const { join, hello, held } = pending
    const own = built.own
    const last = held ? copyOf(lockedCopy ?? built.doc) : built.doc
    const old = missed.length ? own.beforeOp(missed, last) : last
    let words = old
    const heldTextOf = (doc: Y.Doc) => {
      const shown = deps.ports.held(doc)
      words = shown.words
      return shown.text
    }
    const decided = rejoin({ old, own, seen, base, fresh: join.doc, hello, changed: pending.changed, takeOut, ops: missed, textOf: held ? heldTextOf : deps.textOf })
    decided.kind === 'conflict' && own.shownIn(join.doc, old)
    missed = []
    decided.kind === 'merge' && Y.applyUpdate(join.doc, decided.update, MERGED)
    build(join)
    hello && heard(hello, join, false)
    decided.kind === 'conflict' && show({ text: decided.text, ...(decided.notice && { notice: decided.notice }) }, words)
    keeps.rejoined(join.doc)
    release(decided.kind !== 'conflict')
  }

  function drop() {
    built = undefined
    carried = undefined
    lockedCopy = undefined
    missed = []
    seen = undefined
    base = undefined
    takeOut = undefined
    waiting && clearTimeout(waiting.timer)
    waiting = undefined
  }

  return {
    offer: offerOf,
    built: () => built,
    base: () => base,
    ops: () => seen?.ops,
    rework(words: Y.Doc, notice?: string) {
      const now = built
      const offer = now && !words.gc ? offerOf({ last: words, fresh: now.doc, own: now.own, ops: [], held: false, notice }) : undefined
      const changed = now && deps.textOf(words) !== deps.textOf(now.doc)
      return offer ?? (changed ? { shown: { text: deps.textOf(words), ...(notice && { notice }), keepless: true }, words } : undefined)
    },
    heard,
    forget() {
      const last = built ?? carried
      last?.own.stop()
      user && last?.own.pastBase(base ?? EMPTY) && keepRecord(user, last.text, { doc: last.doc, own: last.own, seen, base })
      drop()
    },
    carry() {
      carried = built ?? carried
      built = undefined
      waiting && clearTimeout(waiting.timer)
      waiting = undefined
    },
    meet(text: string, person: string) {
      if (user !== undefined && user !== person) {
        ;(built ?? carried)?.own.stop()
        drop()
      }
      user = person
      keepRecordsOf(person)
      built || carried || restore(text, person)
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
      waiting || (base = next)
    },
    saw(unlock: { ops: number, takeOut: Uint8Array, edit: Uint8Array, prior: Uint8Array, base: Uint8Array }) {
      seen &&= { ...seen, ops: unlock.ops }
      takeOut = unlock.takeOut
      missed.push(opChangeOf(unlock))
    },
    checked() {
      missed = []
    },
    ended(join: OpenJoin, copy: Y.Doc | undefined, also: readonly OpChange[] = []) {
      join === built && (lockedCopy = copy)
      missed.push(...also)
    },
    unheld(join: OpenJoin, unlock: { changed: boolean, edit: Uint8Array, prior: Uint8Array, base: Uint8Array, takeOut: Uint8Array }) {
      if (waiting?.join !== join) {
        return false
      }
      waiting.changed ||= unlock.changed
      missed.push(opChangeOf(unlock))
      decide()
      return true
    },
    unlocked(join: OpenJoin, unlock: { base: Uint8Array, notice?: string }, also: readonly OpChange[] = []) {
      if (waiting?.join !== join) {
        return false
      }
      missed.push(...also)
      waiting.changed = true
      waiting.held = true
      waiting.hello &&= { ...waiting.hello, base: unlock.base }
      unlock.notice && notice(unlock.notice)
      decide()
      return true
    },
  }
}
