// The conflict message a session shows through the field saver: Keep mine starts a `keep` op with the window's words and what its join holds of the room, and shows them again, one message at a time, if it fails or its unlock or a rejoin leaves theirs, Use theirs drops them, and Copy copies them.
import { shallowRef } from 'vue'
import * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { Conflict } from './contracts'
import type { Messages } from './protocol'

export interface ConflictDeps {
  saver: () => Pick<CwaFieldSaver, 'conflict' | 'resolved'>
  room: () => { name: string, seen: () => Uint8Array, send: (message: Messages['fromWindow']) => void } | undefined
  copy: (text: string) => Promise<void> | void
  tookTheirs: () => void
  started: (opId: string) => void
}

interface Kept { shown: Conflict, words: Y.Doc }

let opCount = 0
const newOpId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++opCount}`

export function useConflict({ saver, room, copy, tookTheirs, started }: ConflictDeps) {
  const conflict = shallowRef<Conflict>()
  let words: Y.Doc | undefined
  const keeping = new Map<string, Kept>()
  const again: Kept[] = []

  function show(shown: Conflict, from: Y.Doc) {
    conflict.value = shown
    words = from
    shown.copyOnly || saver().conflict({ value: shown.text, keepMine, loadNew: useTheirs })
  }

  function drop() {
    const open = conflict.value
    conflict.value = undefined
    words = undefined
    open && saver().resolved()
  }

  async function keepMine() {
    const open = conflict.value
    const into = room()
    if (!open || open.copyOnly || !words) {
      return
    }
    if (!into) {
      throw new Error('This text is not connected yet.')
    }
    const opId = newOpId()
    const kept = { shown: open, words }
    keeping.set(opId, kept)
    drop()
    started(opId)
    into.send({ type: 'start', opId, op: { kind: 'keep', room: into.name, update: Y.encodeStateAsUpdate(kept.words), seen: into.seen() } })
    next()
  }

  function useTheirs() {
    if (conflict.value) {
      drop()
      tookTheirs()
      next()
    }
  }

  function next() {
    const kept = conflict.value ? undefined : again.shift()
    kept && show(kept.shown, kept.words)
  }

  function failed(opId: string, notice?: string) {
    const kept = keeping.get(opId)
    if (kept) {
      keeping.delete(opId)
      again.push(notice ? { ...kept, shown: { ...kept.shown, notice } } : kept)
      next()
    }
  }

  function unlocked(opId: string, text: string) {
    text === keeping.get(opId)?.shown.text ? keeping.delete(opId) : failed(opId)
  }

  return {
    conflict,
    show(shown: Conflict, from: Y.Doc) {
      conflict.value || show(shown, from)
    },
    drop() {
      keeping.clear()
      again.length = 0
      drop()
    },
    keepMine,
    useTheirs,
    copy: () => Promise.resolve(conflict.value && copy(conflict.value.text)),
    failed,
    unlocked,
    keeping: () => keeping.size > 0,
    rejoined: (text: string) => [...keeping.keys()].forEach(opId => unlocked(opId, text)),
  }
}
