// A join's part in an operation: at `lock` it locks input at once, keeps a lock-time copy, the first lock's while a lock for another op follows one whose unlock never came, and that copy past the lock's end until an unlock is applied, and answers `locked` with its state vector after its typing; at `unlock` it waits until its doc holds the edit, for up to 2 s; a lock 20 s without a renewal expires; a lock for another op while an unlock waits for its edit ends the join, as that edit never arriving would.
import { shallowRef } from 'vue'
import * as Y from 'yjs'
import type { LockPorts } from './contracts'
import { copyOf } from './copy'
import { anyDeleted } from './delete-sets'
import type { Messages } from './protocol'

export const LOCK_EXPIRES_MS = 20_000
export const COVER_MS = 2000

type Unlock = Extract<Messages['toWindow'], { type: 'unlock' }>

export interface WindowLockDeps {
  doc: Y.Doc
  ports: LockPorts
  send: (message: Messages['fromWindow']) => void
  expired: () => void
  uncovered: (unlock: Unlock) => void
  unlocked: (unlock: Unlock, copy: Y.Doc) => void
}

export function holds(doc: Y.Doc, sv: Uint8Array, edit: Uint8Array) {
  const items = [...Y.decodeStateVector(sv)].every(([client, clock]) => Y.getState(doc.store, client) >= clock)
  if (!items) {
    return false
  }
  let deletes: Parameters<typeof anyDeleted>[0]
  try {
    deletes = Y.decodeUpdate(edit).ds
  }
  catch {
    return true
  }
  const ds = Y.snapshot(doc).ds
  return !anyDeleted(deletes, id => !Y.isDeleted(ds, id))
}

export function windowLock({ doc, ports, send, expired, uncovered, unlocked }: WindowLockDeps) {
  const current = shallowRef<{ opId: string, copy: Y.Doc }>()
  let expiry: ReturnType<typeof setTimeout> | undefined
  let waiting: Unlock | undefined
  let stopWaiting = () => {}
  let unfinished: Y.Doc | undefined

  function renew() {
    clearTimeout(expiry)
    expiry = setTimeout(() => {
      end()
      expired()
    }, LOCK_EXPIRES_MS)
  }

  function end() {
    clearTimeout(expiry)
    stopWaiting()
    current.value = undefined
  }

  function finish(unlock: Unlock) {
    const copy = current.value!.copy
    unfinished = undefined
    end()
    unlocked(unlock, copy)
  }

  return {
    current,
    heard(opId: string) {
      if (waiting && waiting.opId !== opId) {
        const missed = waiting
        end()
        return uncovered(missed)
      }
      renew()
      if (current.value?.opId === opId) {
        return
      }
      stopWaiting()
      ports.lockInput()
      current.value = { opId, copy: current.value?.copy ?? copyOf(doc) }
      unfinished = current.value.copy
      send({ type: 'locked', opId, sv: Y.encodeStateVector(doc), seen: Y.encodeSnapshot(Y.snapshot(doc)) })
    },
    unlock(unlock: Unlock) {
      if (current.value?.opId !== unlock.opId) {
        return
      }
      clearTimeout(expiry)
      stopWaiting()
      if (holds(doc, unlock.sv, unlock.edit)) {
        return finish(unlock)
      }
      const check = () => holds(doc, unlock.sv, unlock.edit) && finish(unlock)
      const giveUp = setTimeout(() => {
        end()
        uncovered(unlock)
      }, COVER_MS)
      doc.on('update', check)
      waiting = unlock
      stopWaiting = () => {
        clearTimeout(giveUp)
        doc.off('update', check)
        waiting = undefined
        stopWaiting = () => {}
      }
    },
    end,
    unfinished: () => unfinished,
  }
}
