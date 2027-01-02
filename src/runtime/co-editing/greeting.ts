// Holds a window's typing from the moment a join is built until the owner's hello for the join it is built on comes, saying while it waits, through every lock and unlock meanwhile and every join after it, dropping only the keys an unlock gives up and putting the rest in then unless the session takes them instead, or, for a join built after its hello, at the session's next release, says it holds the text once it has waited 2 s, and says the server can't be reached and ends a join that has gone 20 s without it, unless that join ended first.
import { ref } from 'vue'
import type { LockPorts } from './contracts'

export function awaitHello({ ports, ms, shownAfter, unreachable, expired = () => {}, takes = () => false }: { ports: LockPorts, ms: number, shownAfter: number, unreachable: (on: boolean) => void, expired?: (join: object) => void, takes?: (keys: boolean) => boolean }) {
  let waitingOn: object | undefined
  let held = false
  let opHeld = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let late = false
  let showing: ReturnType<typeof setTimeout> | undefined
  const awaiting = ref(false)
  const greeted = new WeakSet<object>()

  function lock() {
    held = true
    ports.lockInput()
  }

  function unlock(keys: boolean) {
    held = false
    const taken = takes(keys)
    ports.unlockInput(keys && !taken)
  }

  function stopWaiting() {
    clearTimeout(timer)
    timer = undefined
    clearTimeout(showing)
    showing = undefined
    awaiting.value = false
    waitingOn = undefined
    late && unreachable(false)
    late = false
  }

  const gated: LockPorts = {
    ...ports,
    lockInput() {
      opHeld = true
      if (!waitingOn || !held) {
        lock()
      }
    },
    unlockInput(keys) {
      opHeld = false
      if (!waitingOn) {
        return unlock(keys)
      }
      if (!keys) {
        unlock(false)
        lock()
      }
    },
  }

  return {
    ports: gated,
    late: () => late,
    waiting: () => !!waitingOn,
    awaiting,
    built(join: object) {
      if (greeted.has(join)) {
        stopWaiting()
        return
      }
      waitingOn = join
      held || lock()
      showing ??= setTimeout(() => awaiting.value = true, shownAfter)
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (waitingOn === join) {
          late = true
          unreachable(true)
          expired(join)
        }
      }, ms)
    },
    ended(join: object) {
      if (waitingOn === join) {
        clearTimeout(timer)
        timer = undefined
      }
    },
    hello(join: object) {
      greeted.add(join)
      if (waitingOn === join) {
        stopWaiting()
        opHeld || unlock(true)
      }
    },
    settle(keys: boolean) {
      !waitingOn && held && !opHeld && unlock(keys)
    },
    drop() {
      const wasWaiting = !!waitingOn
      stopWaiting()
      wasWaiting && held && !opHeld && unlock(false)
    },
  }
}
