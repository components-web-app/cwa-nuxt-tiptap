// The Redis a lone server uses when none is set: its keys with their expiry, swept of the expired at most once a minute, a scan of them by pattern, the two lease scripts and the term counter's raise, run by the one script runner the specs' Redis uses too, and its channels, all in this process.
import { DELETE, EXPIRE } from '../owner/lease'
import { RAISE } from '../owner/term'
import type { Redis, Subscriber } from '../owner/ports'

type Handler = (channel: string, message: string) => void

const SWEEP_MS = 60_000

export function matchOf(args: (string | number)[]) {
  const at = args.findIndex(arg => String(arg).toUpperCase() === 'MATCH')
  const glob = at >= 0 ? String(args[at + 1]) : '*'
  const source = glob.replace(/\\(.)|(\*)|(\?)|([.+^${}()|[\]\\])/g, (_all, escaped?: string, star?: string, one?: string, special?: string) =>
    escaped !== undefined ? escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : star ? '.*' : one ? '.' : `\\${special}`)
  const pattern = new RegExp(`^${source}$`, 's')
  return (key: string) => pattern.test(key)
}

export interface ScriptKeys {
  value: (key: string) => string | undefined
  set: (key: string, value: string) => void
  expire: (key: string, ms: number) => void
  delete: (key: string) => void
}

export function runScript(keys: ScriptKeys, script: string, key: string, value: string | number, ms?: string | number) {
  if (script === RAISE) {
    if (Number(keys.value(key) ?? 0) >= Number(value)) {
      return 0
    }
    keys.set(key, String(value))
    return 'OK'
  }
  if (script !== EXPIRE && script !== DELETE) {
    throw new Error('Only the two lease scripts and the term raise run in memory')
  }
  if (keys.value(key) !== String(value)) {
    return 0
  }
  if (script === EXPIRE) {
    keys.expire(key, Number(ms))
  }
  else {
    keys.delete(key)
  }
  return 1
}

export function createLoneRedis(now = Date.now) {
  const keys = new Map<string, { value: string, expires?: number }>()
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

  const scriptKeys: ScriptKeys = {
    value: key => live(key)?.value,
    set(key, value) {
      keys.set(key, { value })
    },
    expire(key, ms) {
      keys.get(key)!.expires = now() + ms
    },
    delete(key) {
      keys.delete(key)
    },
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
    async eval(script, _count, key, value, ms) {
      return runScript(scriptKeys, script, String(key), value!, ms)
    },
    async publish(channel, message) {
      if (!channels.has(channel)) {
        return 0
      }
      queueMicrotask(() => handlers.forEach(handler => handler(channel, message)))
      return 1
    },
    async scan(_cursor, ...args) {
      const matches = matchOf(args)
      return ['0', [...keys.keys()].filter(key => live(key) && matches(key))]
    },
  }

  const subscriber: Subscriber = {
    subscribe: async (...named) => named.forEach(channel => channels.add(channel)),
    unsubscribe: async (...named) => named.forEach(channel => channels.delete(channel)),
    on: (event: string, handler: Handler) => event === 'message' && handlers.add(handler),
  }

  return { redis, subscriber, size: () => keys.size }
}
