// Counts a text's operations: one more for each, from Redis, starting at what Redis or its rows record, whichever is higher, and never twice from this owner.
import type { Redis } from './ports'

export function createOpsCounter({ redis, key }: { redis: Pick<Redis, 'get' | 'incr'>, key: string }) {
  let last = 0
  return {
    ops: () => last,
    async counted() {
      const held = Number(await redis.get(key).catch(() => null))
      last = Math.max(last, Number.isSafeInteger(held) ? held : 0)
    },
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
