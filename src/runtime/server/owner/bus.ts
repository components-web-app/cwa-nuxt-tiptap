// One server's Redis channels: publishes that never throw while Redis is away, each message handed to the listeners of its channel, a channel Redis could not be asked for asked for again until it is, and a gap reported, since Redis may have dropped messages meanwhile, whenever such a channel is heard again or its subscriber reconnects and Redis has confirmed each channel to it once more.
import type { Clock, Redis, Subscriber } from './ports'

export type Listener = (message: string) => void

const RESUBSCRIBE_MS = 1000

export function createBus(redis: Redis, subscriber: Subscriber, clock: Pick<Clock, 'after'>) {
  const listeners = new Map<string, Set<Listener>>()
  const gaps = new Set<() => void>()
  const gap = () => [...gaps].forEach(listener => listener())
  subscriber.on('message', (channel, message) => [...listeners.get(channel) ?? []].forEach(listener => listener(message)))
  subscriber.on('ready', () => Promise.all([...listeners].map(([channel, set]) => subscribe(channel, set))).then(gap))

  async function subscribe(channel: string, set: Set<Listener>, again = false) {
    const done = await subscriber.subscribe(channel).then(() => true, () => false)
    done ? again && gap() : clock.after(RESUBSCRIBE_MS, () => listeners.get(channel) === set && subscribe(channel, set, true))
  }

  return {
    publish: (channel: string, message: string) => redis.publish(channel, message).then(() => true, () => false),
    async listen(channel: string, listener: Listener) {
      const known = listeners.get(channel)
      const set = known ?? new Set<Listener>()
      set.add(listener)
      if (!known) {
        listeners.set(channel, set)
        await subscribe(channel, set)
      }
      return () => {
        set.delete(listener)
        if (!set.size && listeners.get(channel) === set) {
          listeners.delete(channel)
          subscriber.unsubscribe(channel).catch(() => {})
        }
      }
    },
    onGap(listener: () => void) {
      gaps.add(listener)
      return () => {
        gaps.delete(listener)
      }
    },
  }
}

export type Bus = ReturnType<typeof createBus>
