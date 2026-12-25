// One server's Redis channels: publishes that never throw while Redis is away, each message handed to the listeners of its channel, and a channel Redis could not be asked for asked for again until it is.
import type { Clock, Redis, Subscriber } from './ports'

export type Listener = (message: string) => void

export const RESUBSCRIBE_MS = 1000

export function createBus(redis: Redis, subscriber: Subscriber, clock: Pick<Clock, 'after'>) {
  const listeners = new Map<string, Set<Listener>>()
  subscriber.on('message', (channel, message) => [...listeners.get(channel) ?? []].forEach(listener => listener(message)))

  async function subscribe(channel: string, set: Set<Listener>) {
    const done = await subscriber.subscribe(channel).then(() => true, () => false)
    done || clock.after(RESUBSCRIBE_MS, () => listeners.get(channel) === set && subscribe(channel, set))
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
  }
}

export type Bus = ReturnType<typeof createBus>
