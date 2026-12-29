// A join's part in an operation: at `lock` it locks input at once, keeps a lock-time copy, the first lock's while a lock for another op follows one whose unlock never came, and that copy past the lock's end until an unlock is applied, and answers `locked` with its state vector after its typing; at `unlock` it waits until its doc holds the edit, for up to 2 s; a lock 20 s without a renewal expires; a lock for another op while an unlock waits for its edit ends the join, as that edit never arriving would; an unlock whose lock it never had is checked once its doc holds the edit, ending the join if that takes over 2 s, or, while it holds another op's lock or once a lock comes, counted with that lock's op; and it gives the ops whose deletes a join that ended never checked its words against.
import { shallowRef } from 'vue'
import * as Y from 'yjs'
import type { LockPorts } from './contracts'
import { copyOf } from './copy'
import { anyDeleted, bothOps, opChangeOf } from './delete-sets'
import type { OpChange } from './delete-sets'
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
  unlocked: (unlock: Unlock, copy: Y.Doc, also?: OpChange) => void
  unheld: (unlock: Unlock, copy: Y.Doc) => void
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

function waitFor(doc: Y.Doc, unlock: Unlock, done: () => void, gaveUp: () => void) {
  const check = () => holds(doc, unlock.sv, unlock.edit) && (stop(), done())
  const giveUp = setTimeout(() => {
    stop()
    gaveUp()
  }, COVER_MS)
  const stop = () => {
    clearTimeout(giveUp)
    doc.off('update', check)
  }
  doc.on('update', check)
  return stop
}

export function windowLock({ doc, ports, send, expired, uncovered, unlocked, unheld }: WindowLockDeps) {
  const current = shallowRef<{ opId: string, copy: Y.Doc, also?: OpChange }>()
  let expiry: ReturnType<typeof setTimeout> | undefined
  let waiting: Unlock | undefined
  let stopWaiting = () => {}
  let unfinished: { copy: Y.Doc, also?: OpChange } | undefined
  const unchecked = new Map<string, { op: OpChange, stop: () => void }>()
  const done = new Set<string>()

  function renew() {
    clearTimeout(expiry)
    expiry = setTimeout(() => {
      end()
      expired()
    }, LOCK_EXPIRES_MS)
  }

  function release() {
    clearTimeout(expiry)
    stopWaiting()
    current.value = undefined
  }

  function end() {
    release()
    unchecked.forEach(one => one.stop())
  }

  function finish(unlock: Unlock) {
    const { copy, also } = current.value!
    unfinished = undefined
    done.add(unlock.opId)
    release()
    unlocked(unlock, copy, also)
  }

  function unheard(unlock: Unlock) {
    if (done.has(unlock.opId) || unchecked.has(unlock.opId)) {
      return
    }
    const op = opChangeOf(unlock.edit, unlock.prior)
    done.add(unlock.opId)
    if (current.value) {
      current.value.also = bothOps(current.value.also, op)
      return
    }
    const check = () => {
      unchecked.delete(unlock.opId)
      unheld(unlock, copyOf(doc))
    }
    if (holds(doc, unlock.sv, unlock.edit)) {
      return check()
    }
    unchecked.set(unlock.opId, { op, stop: waitFor(doc, unlock, check, expired) })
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
      unchecked.forEach(one => one.stop())
      const folded = [...unchecked.values()].reduce<OpChange | undefined>((all, one) => bothOps(all, one.op), current.value?.also)
      unchecked.clear()
      current.value = { opId, copy: current.value?.copy ?? copyOf(doc), ...(folded && { also: folded }) }
      unfinished = current.value
      send({ type: 'locked', opId, sv: Y.encodeStateVector(doc), seen: Y.encodeSnapshot(Y.snapshot(doc)) })
    },
    unlock(unlock: Unlock) {
      if (current.value?.opId !== unlock.opId) {
        return unheard(unlock)
      }
      clearTimeout(expiry)
      stopWaiting()
      if (holds(doc, unlock.sv, unlock.edit)) {
        return finish(unlock)
      }
      waiting = unlock
      const stop = waitFor(doc, unlock, () => finish(unlock), () => {
        end()
        uncovered(unlock)
      })
      stopWaiting = () => {
        stop()
        waiting = undefined
        stopWaiting = () => {}
      }
    },
    end,
    unfinished: () => unfinished?.copy,
    missed: () => [...unchecked.values()].reduce<OpChange | undefined>((all, one) => bothOps(all, one.op), unfinished?.also),
  }
}
