// Counts a text's operations: one more for each, from Redis, never below what its rows record and never twice from this owner.
import type { Redis } from './ports'

export function createOpsCounter({ redis, key }: { redis: Pick<Redis, 'incr'>, key: string }) {
  let last = 0
  return {
    ops: () => last,
    seen(ops: number) {
      last = Math.max(last, ops)
    },
    async next() {
      const counted = await redis.incr(key).catch(() => 0)
      last = Math.max(counted, last + 1)
      return last
    },
  }
}
