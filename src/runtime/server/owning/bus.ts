// One server's Redis channels: publishes that never throw while Redis is away, and each message handed to the listeners of its channel.
import type { Redis, Subscriber } from './ports'

export type Listener = (message: string) => void

export function createBus(redis: Redis, subscriber: Subscriber) {
  const listeners = new Map<string, Set<Listener>>()
  subscriber.on('message', (channel, message) => [...listeners.get(channel) ?? []].forEach(listener => listener(message)))

  return {
    publish: (channel: string, message: string) => redis.publish(channel, message).then(() => true, () => false),
    async listen(channel: string, listener: Listener) {
      const known = listeners.get(channel)
      const set = known ?? new Set<Listener>()
      set.add(listener)
      if (!known) {
        listeners.set(channel, set)
        await subscriber.subscribe(channel).catch(() => {})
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
