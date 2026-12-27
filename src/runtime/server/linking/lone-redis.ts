// The Redis a lone server uses when none is set: its keys and hashes with their expiry, swept of the expired at most once a minute, a scan of them by pattern, the two lease scripts and its channels, all in this process.
import { DELETE, EXPIRE } from '../owner/lease'
import type { Redis, Subscriber } from '../owner/ports'

type Handler = (channel: string, message: string) => void

const SWEEP_MS = 60_000

function wholeArguments(args: string[], per: number) {
  if (!args.length || args.length % per) {
    throw new Error('ERR wrong number of arguments')
  }
  return args
}

export function matchOf(args: (string | number)[]) {
  const at = args.findIndex(arg => String(arg).toUpperCase() === 'MATCH')
  const glob = at >= 0 ? String(args[at + 1]) : '*'
  const source = glob.replace(/\\(.)|(\*)|(\?)|([.+^${}()|[\]\\])/g, (_all, escaped?: string, star?: string, one?: string, special?: string) =>
    escaped !== undefined ? escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : star ? '.*' : one ? '.' : `\\${special}`)
  const pattern = new RegExp(`^${source}$`, 's')
  return (key: string) => pattern.test(key)
}

export function createLoneRedis(now = Date.now) {
  const keys = new Map<string, { value: string, expires?: number, fields?: Map<string, string> }>()
  const channels = new Set<string>()
  const handlers = new Set<Handler>()
  let swept = now()

  const live = (key: string) => {
    const found = keys.get(key)
    if (found?.expires !== undefined && found.expires <= now()) {
      keys.delete(key)
      return undefined
    }
    return found
  }

  const sweep = () => {
    if (now() - swept < SWEEP_MS) {
      return
    }
    swept = now()
    keys.forEach((found, key) => found.expires !== undefined && found.expires <= swept && keys.delete(key))
  }

  const fieldsOf = (key: string) => {
    const found = live(key)
    if (found?.fields) {
      return found.fields
    }
    sweep()
    const fields = new Map<string, string>()
    keys.set(key, { value: '', fields })
    return fields
  }

  const redis: Redis = {
    get: async key => live(key)?.value ?? null,
    async set(key, value, ...options) {
      const flags = options.map(option => String(option).toUpperCase())
      if (flags.includes('NX') && live(key)) {
        return null
      }
      const px = flags.indexOf('PX')
      sweep()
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
    async hsetnx(key, field, value) {
      const fields = fieldsOf(key)
      return fields.has(field) ? 0 : (fields.set(field, value), 1)
    },
    async hset(key, ...pairs) {
      wholeArguments(pairs, 2)
      const fields = fieldsOf(key)
      let added = 0
      for (let at = 0; at < pairs.length; at += 2) {
        added += fields.has(pairs[at]!) ? 0 : 1
        fields.set(pairs[at]!, pairs[at + 1]!)
      }
      return added
    },
    hget: async (key, field) => live(key)?.fields?.get(field) ?? null,
    async hdel(key, ...fields) {
      const found = live(key)?.fields
      const removed = wholeArguments(fields, 1).filter(field => found?.delete(field)).length
      found && !found.size && keys.delete(key)
      return removed
    },
    hmget: async (key, ...fields) => wholeArguments(fields, 1).map(field => live(key)?.fields?.get(field) ?? null),
    async pexpire(key, ms) {
      const found = live(key)
      found && (found.expires = now() + Number(ms))
      return found ? 1 : 0
    },
    async scan(_cursor, ...args) {
      const matches = matchOf(args)
      return ['0', [...keys.keys()].filter(key => live(key) && matches(key))]
    },
  }

  const subscriber: Subscriber = {
    subscribe: async (...named) => named.forEach(channel => channels.add(channel)),
    unsubscribe: async (...named) => named.forEach(channel => channels.delete(channel)),
    on: (_event, handler) => handlers.add(handler),
  }

  return { redis, subscriber, size: () => keys.size }
}
