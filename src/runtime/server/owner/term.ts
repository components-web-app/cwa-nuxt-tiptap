// Holds an owner's term on a text: the lease taken only when free, with a lost answer read back, the term above every row's, each effect and answer let through only while it still holds, work nobody awaits ended quietly when it runs past the term, and an end when outranked that raises the term counter past the term heard and frees the lease.
import { createLease } from './lease'
import type { namesOf } from './names'
import type { Clock, Redis } from './ports'

export class Stopped extends Error {}

const quietly = (error: unknown) => {
  if (!(error instanceof Stopped)) {
    throw error
  }
}

export const RAISE = `if (tonumber(redis.call('get', KEYS[1])) or 0) < tonumber(ARGV[1]) then return redis.call('set', KEYS[1], ARGV[1]) else return 0 end`

export function guardsOf(acting: () => boolean) {
  function check() {
    if (!acting()) {
      throw new Stopped()
    }
  }

  return {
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
    quiet(work: () => unknown) {
      try {
        const running = work()
        running instanceof Promise && running.catch(quietly)
      }
      catch (error) {
        quietly(error)
      }
    },
  }
}

export function createTerm({ redis, clock, names, server, lost }: { redis: Redis, clock: Clock, names: Pick<ReturnType<typeof namesOf>, 'lease' | 'term'>, server: string, lost: () => void }) {
  let term = 0
  let state: 'idle' | 'owning' | 'over' = 'idle'
  const lease = createLease({ redis, clock, key: names.lease, termKey: names.term, server, lost })

  return {
    ...guardsOf(() => state === 'owning' && lease.acting()),
    get term() {
      return term
    },
    get state() {
      return state
    },
    renew: () => lease.renew(),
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
    async outranked(heard: number) {
      state = 'over'
      await redis.eval(RAISE, 1, names.term, heard).catch(() => undefined)
      await lease.release()
    },
    async release() {
      state = 'over'
      await lease.release()
    },
  }
}

export type Term = ReturnType<typeof createTerm>
