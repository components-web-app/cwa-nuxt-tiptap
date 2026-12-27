// Holds a text's lease in Redis: taken only when free, with a lost answer read back, renewed every 5 s only while still ours, released only if ours, and acted on only while the last renewal, counted from when it was sent, is under 10 s old.
import type { Clock, Redis } from './ports'

export const LEASE_MS = 15_000
export const RENEW_MS = 5_000
export const ACTING_MS = 10_000

export const EXPIRE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`
export const DELETE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`

export function termAbove(counted: number, rowTerms: number[]) {
  return Math.max(counted, ...rowTerms.map(term => term + 1))
}

export function createLease({ redis, clock, key, termKey, server, lost }: { redis: Redis, clock: Clock, key: string, termKey: string, server: string, lost: () => void }) {
  let value: string | undefined
  let renewedAt = -Infinity
  let stop = () => {}

  const lose = () => {
    if (value === undefined) {
      return
    }
    value = undefined
    stop()
    lost()
  }

  const check = () => clock.after(ACTING_MS, () => value !== undefined && !acting() && lose())

  function acting() {
    return value !== undefined && clock.now() - renewedAt < ACTING_MS
  }

  async function renew() {
    const sent = clock.now()
    const held = value
    const answer = await redis.eval(EXPIRE, 1, key, held!, LEASE_MS).catch(() => undefined)
    if (held !== value) {
      return
    }
    if (answer === 1) {
      renewedAt = Math.max(renewedAt, sent)
      check()
    }
    else if (answer === 0) {
      lose()
    }
  }

  function schedule() {
    const cancel = clock.after(RENEW_MS, () => {
      if (value === undefined) {
        return
      }
      schedule()
      renew()
    })
    stop = cancel
  }

  return {
    async take() {
      if (value !== undefined) {
        return undefined
      }
      const counted = await redis.incr(termKey).catch(() => undefined)
      if (counted === undefined) {
        return undefined
      }
      const sent = clock.now()
      const mine = `${server}:${counted}`
      const taken = await redis.set(key, mine, 'PX', LEASE_MS, 'NX').then(
        answer => answer === 'OK',
        () => redis.get(key).then(held => held === mine, () => false),
      )
      if (!taken) {
        return undefined
      }
      value = mine
      renewedAt = sent
      schedule()
      check()
      return counted
    },
    acting,
    standDown: lose,
    async release() {
      const held = value
      if (held === undefined) {
        return
      }
      value = undefined
      stop()
      await redis.eval(DELETE, 1, key, held).catch(() => undefined)
    },
  }
}

export type Lease = ReturnType<typeof createLease>
