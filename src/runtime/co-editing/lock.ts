// Locks a window while an operation runs on its room: answers `locked` once all its typing has reached the server, within 1.5 s, and unlocks itself when the lock goes 20 s without a renewal.
import { shallowRef } from 'vue'

export const LOCKED_WITHIN_MS = 1500
export const LOCK_EXPIRES_MS = 20_000

export interface LockProvider {
  readonly synced: boolean
  readonly hasUnsyncedChanges: boolean
  on: (event: 'synced' | 'unsyncedChanges', listener: () => void) => void
  off: (event: 'synced' | 'unsyncedChanges', listener: () => void) => void
}

export interface WindowLockDeps {
  provider: LockProvider
  sendLocked: (opId: string) => void
  answersAtOnce: () => boolean
  typist: (opId: string) => boolean
  expired: () => void
}

export interface Lock { opId: string, typist: boolean }

export function windowLock({ provider, sendLocked, answersAtOnce, typist, expired }: WindowLockDeps) {
  const current = shallowRef<Lock>()
  let expiry: ReturnType<typeof setTimeout> | undefined
  let stopWaiting = () => {}

  function renew() {
    clearTimeout(expiry)
    expiry = setTimeout(() => {
      end()
      expired()
    }, LOCK_EXPIRES_MS)
  }

  function answer(opId: string) {
    const ready = () => answersAtOnce() || (provider.synced && !provider.hasUnsyncedChanges)
    if (ready()) {
      sendLocked(opId)
      return
    }
    const check = () => {
      if (ready() && current.value?.opId === opId) {
        stopWaiting()
        sendLocked(opId)
      }
    }
    const giveUp = setTimeout(() => stopWaiting(), LOCKED_WITHIN_MS)
    provider.on('synced', check)
    provider.on('unsyncedChanges', check)
    stopWaiting = () => {
      clearTimeout(giveUp)
      provider.off('synced', check)
      provider.off('unsyncedChanges', check)
      stopWaiting = () => {}
    }
  }

  function end() {
    clearTimeout(expiry)
    stopWaiting()
    current.value = undefined
  }

  return {
    current,
    heard(opId: string) {
      renew()
      if (current.value?.opId === opId) {
        return
      }
      stopWaiting()
      current.value = { opId, typist: typist(opId) }
      answer(opId)
    },
    end,
  }
}
