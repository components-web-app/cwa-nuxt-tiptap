// The conflict message a session shows through the field saver: Keep mine starts a `keep` op with the window's words and shows them again if it fails or leaves theirs, Use theirs drops them, and Copy copies them.
import { shallowRef } from 'vue'
import * as Y from 'yjs'
import type { CwaFieldSaver } from '#cwa/composables/cwa-field-saver'
import type { Conflict } from './contracts'
import type { Messages } from './protocol'

export interface ConflictDeps {
  saver: () => Pick<CwaFieldSaver, 'conflict' | 'resolved'>
  room: () => { name: string, send: (message: Messages['fromWindow']) => void } | undefined
  copy: (text: string) => Promise<void> | void
  tookTheirs: () => void
  started: (opId: string) => void
}

let opCount = 0
export const newOpId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++opCount}`

export function useConflict({ saver, room, copy, tookTheirs, started }: ConflictDeps) {
  const conflict = shallowRef<Conflict>()
  let words: Y.Doc | undefined
  let keeping: { opId: string, shown: Conflict, words: Y.Doc } | undefined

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
    keeping = { opId, shown: open, words }
    drop()
    started(opId)
    into.send({ type: 'start', opId, op: { kind: 'keep', room: into.name, update: Y.encodeStateAsUpdate(keeping.words) } })
  }

  function useTheirs() {
    if (conflict.value) {
      drop()
      tookTheirs()
    }
  }

  function again(opId: string) {
    const kept = keeping
    if (kept?.opId !== opId) {
      return
    }
    keeping = undefined
    conflict.value || show(kept.shown, kept.words)
  }

  return {
    conflict,
    show(shown: Conflict, from: Y.Doc) {
      conflict.value || show(shown, from)
    },
    drop() {
      keeping = undefined
      drop()
    },
    keepMine,
    useTheirs,
    copy: () => Promise.resolve(conflict.value && copy(conflict.value.text)),
    failed: again,
    unlocked(opId: string, text: string) {
      if (keeping?.opId === opId) {
        text === keeping.shown.text ? keeping = undefined : again(opId)
      }
    },
  }
}
