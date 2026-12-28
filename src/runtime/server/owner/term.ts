// Holds an owner's term on a text: the lease taken only when free, with a lost answer read back, the term above every row's, and each effect and answer let through only while it still holds.
import { createLease } from './lease'
import type { namesOf } from './names'
import type { Clock, Redis } from './ports'

export class Stopped extends Error {}

export function createTerm({ redis, clock, names, server, lost }: { redis: Redis, clock: Clock, names: Pick<ReturnType<typeof namesOf>, 'lease' | 'term'>, server: string, lost: () => void }) {
  let term = 0
  let state: 'idle' | 'owning' | 'over' = 'idle'
  const lease = createLease({ redis, clock, key: names.lease, termKey: names.term, server, lost })

  const acting = () => state === 'owning' && lease.acting()

  function check() {
    if (!acting()) {
      throw new Stopped()
    }
  }

  return {
    get term() {
      return term
    },
    get state() {
      return state
    },
    acting,
    check,
    answer<T>(pending: Promise<T>): Promise<T> {
      return pending.then((value) => {
        check()
        return value
      }, (error: unknown) => {
        check()
        throw error
      })
    },
    act<T>(effect: () => T): T | undefined {
      return acting() ? effect() : undefined
    },
    async take() {
      if (state !== 'idle') {
        return undefined
      }
      const counted = await lease.take()
      if (counted === undefined) {
        return undefined
      }
      if (state !== 'idle') {
        await lease.release()
        return undefined
      }
      state = 'owning'
      term = counted
      return counted
    },
    raise(rowTerms: number[]) {
      term = Math.max(term, ...rowTerms.map(row => row + 1))
      return term
    },
    standDown() {
      state = 'over'
      lease.standDown()
    },
    async release() {
      state = 'over'
      await lease.release()
    },
  }
}

export type Term = ReturnType<typeof createTerm>
