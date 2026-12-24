// A clock on the fake Redis's time for the owner's and the relays' timers: a timer runs only when the test moves time past it, and a paused server's timers wait until it wakes.
import type { FakeRedis } from './fake-redis'

interface Timer { at: number, run: () => void, order: number, tag: string }

export const settled = async () => {
  for (let round = 0; round < 5; round++) {
    await new Promise(resolve => setImmediate(resolve))
  }
}

export function createFakeClock(redis: FakeRedis) {
  let timers: Timer[] = []
  let order = 0
  const paused = new Set<string>()
  const now = () => redis.time.now()

  const after = (tag: string) => (ms: number, run: () => void) => {
    const timer = { at: now() + Math.max(0, ms), run, order: order++, tag }
    timers.push(timer)
    return () => {
      timers = timers.filter(one => one !== timer)
    }
  }

  const due = (until: number) => timers.filter(timer => timer.at <= until && !paused.has(timer.tag)).sort((one, other) => one.at - other.at || one.order - other.order)[0]

  const clock = {
    now,
    after: after(''),
    for: (tag: string) => ({ now, after: after(tag) }),
    pause: (tag: string) => paused.add(tag),
    async resume(tag: string) {
      paused.delete(tag)
      await clock.advance(0)
    },
    forget(tag: string) {
      timers = timers.filter(timer => timer.tag !== tag)
    },
    pending: (tag?: string) => timers.filter(timer => tag === undefined || timer.tag === tag).length,
    async advance(ms: number) {
      const end = now() + ms
      await settled()
      for (let next = due(end); next; next = due(end)) {
        timers = timers.filter(timer => timer !== next)
        next.at > now() && redis.time.advance(next.at - now())
        next.run()
        await settled()
      }
      end > now() && redis.time.advance(end - now())
      await settled()
    },
  }
  return clock
}

export type FakeClock = ReturnType<typeof createFakeClock>
