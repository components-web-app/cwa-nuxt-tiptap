// The Redis a lone server uses when none is set: its keys with their expiry, the two lease scripts and its channels, all in this process.
import { DELETE, EXPIRE } from '../owning/lease'
import type { Redis, Subscriber } from '../owning/ports'

type Handler = (channel: string, message: string) => void

export function createLoneRedis(now = Date.now) {
  const keys = new Map<string, { value: string, expires?: number }>()
  const channels = new Set<string>()
  const handlers = new Set<Handler>()

  const live = (key: string) => {
    const found = keys.get(key)
    if (found?.expires !== undefined && found.expires <= now()) {
      keys.delete(key)
      return undefined
    }
    return found
  }

  const redis: Redis = {
    get: async key => live(key)?.value ?? null,
    async set(key, value, ...options) {
      const flags = options.map(option => String(option).toUpperCase())
      if (flags.includes('NX') && live(key)) {
        return null
      }
      const px = flags.indexOf('PX')
      keys.set(key, { value, ...(px >= 0 && { expires: now() + Number(options[px + 1]) }) })
      return 'OK'
    },
    async incr(key) {
      const next = Number(live(key)?.value ?? 0) + 1
      keys.set(key, { ...live(key), value: String(next) })
      return next
    },
    async eval(script, _count, key, expected, ms) {
      if (live(String(key))?.value !== String(expected)) {
        return 0
      }
      if (script === EXPIRE) {
        keys.get(String(key))!.expires = now() + Number(ms)
        return 1
      }
      if (script === DELETE) {
        keys.delete(String(key))
        return 1
      }
      throw new Error('The lone Redis runs only the two lease scripts')
    },
    async publish(channel, message) {
      if (!channels.has(channel)) {
        return 0
      }
      queueMicrotask(() => handlers.forEach(handler => handler(channel, message)))
      return 1
    },
  }

  const subscriber: Subscriber = {
    subscribe: async (...named) => named.forEach(channel => channels.add(channel)),
    unsubscribe: async (...named) => named.forEach(channel => channels.delete(channel)),
    on: (_event, handler) => handlers.add(handler),
  }

  return { redis, subscriber }
}
