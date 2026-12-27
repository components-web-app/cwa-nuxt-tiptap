// Locks a text for one operation: sends the lock with its until, renews it every 5 s while the owner acts, and waits until every server with windows on the text has acked: each one the owner has heard, and each one whose presence key names windows.
import type { Clock } from '../owner/ports'
import type { OwnerCore } from '../owner/core'
import type { Run } from './pipeline'

export const ACK_MS = 2500
export const LOCK_RENEW_MS = 5000
export const LOCK_UNTIL_MS = 20_000

export function waitUntil(clock: Clock, run: Run, ms: number, ready: () => boolean) {
  return new Promise<boolean>((resolve) => {
    if (ready()) {
      resolve(true)
      return
    }
    const finish = (value: boolean) => {
      cancel()
      run.poke = () => {}
      resolve(value)
    }
    const cancel = clock.after(ms, () => finish(ready()))
    run.poke = () => ready() && finish(true)
  })
}

export function sendLock(core: OwnerCore, run: Run) {
  const lock = () => core.send({ type: 'lock', opId: run.started.opId, room: core.room().name, until: core.clock.now() + LOCK_UNTIL_MS })
  let cancel = () => {}
  const renew = () => {
    cancel = core.clock.after(LOCK_RENEW_MS, () => {
      if (core.acting()) {
        lock()
        renew()
      }
    })
  }
  lock()
  renew()
  return () => cancel()
}

export async function acked(core: OwnerCore, run: Run) {
  const keyed = await core.keyed()
  return waitUntil(core.clock, run, ACK_MS, () => [...keyed, ...core.present()].every(server => run.acks.has(server)))
}
