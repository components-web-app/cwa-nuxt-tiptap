// The conflict message a session shows through the field saver: Keep mine starts a `keep` op with the window's words without their history, what its join holds of the room, the op count it was shown at and any text they were typed onto or own update of the window's they hold, names the editor IDs every own update it shows, runs or holds was typed under, the open one's first, says while any it started is unanswered and settles each one however it ends, giving one up whose lock doesn't come within 10 s and telling the owner it is done with it, saying when one wasn't kept for that or for starting late, and shows them again, one message at a time, once no Keep mine runs, a conflict that came while one was open, if it fails, without Keep mine, and saying so in the field's status until that message closes, when the status goes back to what the session says, for an own update that can't go in or was refused, or for a message that waited while a Keep mine settled unless it offers only Copy, worked out again on the text as it is for a whole text a Delete ran since, or if its unlock, for words with no text they were typed onto nor own update, or a rejoin leaves theirs, Use theirs drops them, and Copy copies them.
import { ref, shallowRef } from 'vue'
import * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { Conflict } from './contracts'
import { DELETED_SINCE, LATE, UNPLACED } from './protocol'
import type { Messages } from './protocol'
import { newOpId } from './socket'

export const KEEPLESS_MESSAGE = 'Some of your words can\'t go back in where you typed them. Copy them before you continue.'

const KEEP_LOCK_MS = 10_000

export interface Offer { shown: Conflict, words: Y.Doc, onto?: Uint8Array, own?: Uint8Array }

export interface ConflictDeps {
  saver: () => Pick<CwaFieldSaver, 'conflict' | 'resolved' | 'failed' | 'saved'>
  room: () => { name: string, seen: () => Uint8Array, send: (message: Messages['fromWindow']) => void } | undefined
  ops: () => number | undefined
  bare: (words: Y.Doc) => Y.Doc
  rework: (words: Y.Doc) => Offer | undefined
  copy: (text: string) => Promise<void> | void
  tookTheirs: () => void
  started: (opId: string) => void
  settled: (opId: string) => void
  cleared: () => void
}

interface Kept extends Offer { at?: number }

const clientsOf = (own: Uint8Array) => Y.decodeUpdate(own).structs.map(struct => struct.id.client)

export function useConflict({ saver, room, ops, bare, rework, copy, tookTheirs, started, settled, cleared }: ConflictDeps) {
  const conflict = shallowRef<Conflict>()
  let open: Kept | undefined
  const keeping = new Map<string, Kept>()
  const awaitingLock = new Map<string, ReturnType<typeof setTimeout>>()
  const running = ref(false)
  const again: Kept[] = []
  const counted = () => running.value = keeping.size > 0
  const settle = (opId: string) => {
    lockCame(opId)
    keeping.delete(opId)
    settled(opId)
    again.forEach(keepless)
    keeping.size || next()
  }

  function show(kept: Kept) {
    conflict.value = kept.shown
    open = kept
    kept.shown.keepless && saver().failed(KEEPLESS_MESSAGE)
    kept.shown.copyOnly || kept.shown.keepless || saver().conflict({ value: kept.shown.text, keepMine, loadNew: useTheirs })
  }

  function drop() {
    const shown = conflict.value
    conflict.value = undefined
    open = undefined
    shown && saver().resolved()
    shown?.keepless && cleared()
  }

  async function keepMine() {
    const kept = open
    const into = room()
    if (!kept || kept.shown.copyOnly || kept.shown.keepless) {
      return
    }
    if (!into) {
      throw new Error('This text is not connected yet.')
    }
    const opId = newOpId()
    keeping.set(opId, kept)
    counted()
    drop()
    started(opId)
    into.send({ type: 'start', opId, op: { kind: 'keep', room: into.name, update: Y.encodeStateAsUpdate(bare(kept.words)), seen: into.seen(), ...(kept.onto && { onto: kept.onto }), ...(kept.own && { own: kept.own }), ...(kept.at !== undefined && { at: kept.at }) } })
    awaitingLock.set(opId, setTimeout(() => giveUp(opId), KEEP_LOCK_MS))
  }

  function lockCame(opId: string) {
    clearTimeout(awaitingLock.get(opId))
    awaitingLock.delete(opId)
  }

  function giveUp(opId: string) {
    room()?.send({ type: 'done', opId, ok: false })
    failed(opId, undefined, LATE)
  }

  function useTheirs() {
    if (conflict.value) {
      drop()
      tookTheirs()
      next()
    }
  }

  function keepless(kept: Kept) {
    kept.shown.copyOnly || (kept.shown = { ...kept.shown, keepless: true, unkept: undefined })
  }

  function next() {
    const kept = conflict.value ? undefined : again.shift()
    kept && show(kept)
  }

  function shownAgain(kept: Kept, notice: string | undefined, reason: string | undefined) {
    if (reason === DELETED_SINCE && !kept.own && !kept.onto) {
      const redone = rework(kept.words)
      return redone && { ...redone, at: ops() }
    }
    if (kept.own && (reason === UNPLACED || reason === 'refused')) {
      return { ...kept, shown: { ...kept.shown, keepless: true } }
    }
    return { ...kept, shown: { ...kept.shown, ...(notice && { notice }), unkept: reason === LATE || undefined } }
  }

  function failed(opId: string, notice?: string, reason?: string) {
    const kept = keeping.get(opId)
    if (kept) {
      settle(opId)
      counted()
      const shown = shownAgain(kept, notice, reason)
      shown && again.push(shown)
      next()
    }
  }

  function judged(opId: string, text: string) {
    text === keeping.get(opId)?.shown.text ? settle(opId) : failed(opId)
    counted()
  }

  function unlocked(opId: string, text: string) {
    const kept = keeping.get(opId)
    kept?.onto || kept?.own ? settle(opId) : judged(opId, text)
    counted()
  }

  return {
    conflict,
    show(shown: Conflict, words: Y.Doc, kept: Pick<Offer, 'onto' | 'own'> = {}) {
      const at = ops()
      const offer = { shown, words, ...kept, ...(at !== undefined && { at }) }
      conflict.value ? again.push(offer) : show(offer)
    },
    drop() {
      again.length = 0
      ;[...keeping.keys()].forEach(settle)
      counted()
      drop()
    },
    keepMine,
    useTheirs,
    copy: () => Promise.resolve(conflict.value && copy(conflict.value.text)),
    failed,
    unlocked,
    locked: lockCame,
    keeping: () => keeping.size > 0,
    ownIds: () => [...new Set([open, ...keeping.values(), ...again].flatMap(kept => kept?.own ? clientsOf(kept.own) : []))],
    running,
    rejoined: (text: string) => [...keeping.keys()].forEach(opId => judged(opId, text)),
  }
}
