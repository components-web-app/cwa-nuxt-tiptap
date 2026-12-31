// The conflict message a session shows through the field saver: Keep mine starts a `keep` op with the window's words, what its join holds of the room and any text they were typed onto, says while any it started is unanswered and settles each one however it ends, giving one up whose lock doesn't come within 10 s and telling the owner it is done with it, saying when one wasn't kept for that or for starting late, and shows them again, one message at a time, as it does, once no Keep mine runs, a conflict that came while one was open, if it fails, or if its unlock, for words with no text they were typed onto, or a rejoin leaves theirs, Use theirs drops them, and Copy copies them, a message that waited while a Keep mine settled offering only Copy and Use theirs.
import { ref, shallowRef } from 'vue'
import * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { Conflict } from './contracts'
import type { Messages } from './protocol'
import { newOpId } from './socket'

const KEEP_LOCK_MS = 10_000

export interface ConflictDeps {
  saver: () => Pick<CwaFieldSaver, 'conflict' | 'resolved'>
  room: () => { name: string, seen: () => Uint8Array, send: (message: Messages['fromWindow']) => void } | undefined
  copy: (text: string) => Promise<void> | void
  tookTheirs: () => void
  started: (opId: string) => void
  settled: (opId: string) => void
}

interface Kept { shown: Conflict, words: Y.Doc, onto?: Uint8Array }

export function useConflict({ saver, room, copy, tookTheirs, started, settled }: ConflictDeps) {
  const conflict = shallowRef<Conflict>()
  let words: Y.Doc | undefined
  let onto: Uint8Array | undefined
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

  function show(shown: Conflict, from: Y.Doc, typedOnto?: Uint8Array) {
    conflict.value = shown
    words = from
    onto = typedOnto
    shown.copyOnly || saver().conflict({ value: shown.text, keepMine, loadNew: useTheirs })
  }

  function drop() {
    const open = conflict.value
    conflict.value = undefined
    words = undefined
    onto = undefined
    open && saver().resolved()
  }

  async function keepMine() {
    const open = conflict.value
    const into = room()
    if (open?.keepless) {
      saver().conflict({ value: open.text, keepMine, loadNew: useTheirs })
      return
    }
    if (!open || open.copyOnly || !words) {
      return
    }
    if (!into) {
      throw new Error('This text is not connected yet.')
    }
    const opId = newOpId()
    const kept: Kept = { shown: open, words, ...(onto && { onto }) }
    keeping.set(opId, kept)
    counted()
    drop()
    started(opId)
    into.send({ type: 'start', opId, op: { kind: 'keep', room: into.name, update: Y.encodeStateAsUpdate(kept.words), seen: into.seen(), ...(kept.onto && { onto: kept.onto }) } })
    awaitingLock.set(opId, setTimeout(() => giveUp(opId), KEEP_LOCK_MS))
  }

  function lockCame(opId: string) {
    clearTimeout(awaitingLock.get(opId))
    awaitingLock.delete(opId)
  }

  function giveUp(opId: string) {
    room()?.send({ type: 'done', opId, ok: false })
    failed(opId, undefined, true)
  }

  function useTheirs() {
    if (conflict.value) {
      drop()
      tookTheirs()
      next()
    }
  }

  function keepless(kept: Kept) {
    kept.shown = { ...kept.shown, keepless: true, unkept: undefined }
  }

  function next() {
    const kept = conflict.value ? undefined : again.shift()
    kept && show(kept.shown, kept.words, kept.onto)
  }

  function failed(opId: string, notice?: string, unkept?: boolean) {
    const kept = keeping.get(opId)
    if (kept) {
      settle(opId)
      counted()
      again.push({ ...kept, shown: { ...kept.shown, ...(notice && { notice }), unkept: unkept || undefined } })
      next()
    }
  }

  function judged(opId: string, text: string) {
    text === keeping.get(opId)?.shown.text ? settle(opId) : failed(opId)
    counted()
  }

  function unlocked(opId: string, text: string) {
    keeping.get(opId)?.onto ? settle(opId) : judged(opId, text)
    counted()
  }

  return {
    conflict,
    show(shown: Conflict, from: Y.Doc, typedOnto?: Uint8Array) {
      conflict.value ? again.push({ shown, words: from, ...(typedOnto && { onto: typedOnto }) }) : show(shown, from, typedOnto)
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
    running,
    rejoined: (text: string) => [...keeping.keys()].forEach(opId => judged(opId, text)),
  }
}
