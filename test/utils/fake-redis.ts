// An in-memory Redis for the owner's lease, its term, the owners of editor IDs and its channels: keys and hashes with expiry on a fake clock and a scan of them by pattern, pub/sub whose messages can be held, dropped or reordered, and the two lease scripts.
import { matchOf } from '../../src/runtime/server/linking/lone-redis'

type Handler = (channel: string, message: string) => void

export interface HeldMessage { channel: string, message: string, to: string }

interface Key { value: string, expires?: number, fields?: Map<string, string> }

const SCRIPT = /^if redis\.call\(\s*['"]get['"]\s*,\s*keys\[1\]\s*\)\s*==\s*argv\[1\]\s*then\s*return redis\.call\(\s*['"](pexpire|del)['"]\s*,\s*keys\[1\]\s*(,\s*argv\[2\]\s*)?\)\s*else\s*return 0\s*end$/

export function createFakeRedis() {
  let clock = 0
  let keys = new Map<string, Key>()
  const clients = new Map<string, { channels: Set<string>, handlers: Set<Handler>, open: boolean }>()
  const held = { on: false, waiting: [] as HeldMessage[] }

  const live = (name: string) => {
    const key = keys.get(name)
    if (key?.expires !== undefined && key.expires <= clock) {
      keys.delete(name)
      return undefined
    }
    return key
  }

  const hand = ({ channel, message, to }: HeldMessage) => {
    const client = clients.get(to)
    client?.open && client.channels.has(channel) && client.handlers.forEach(handler => handler(channel, message))
  }

  const take = (which: (message: HeldMessage) => boolean) => {
    const taken = held.waiting.filter(which)
    held.waiting = held.waiting.filter(message => !taken.includes(message))
    return taken
  }

  function pexpire(name: string, ms: number) {
    const key = live(name)
    key && (key.expires = clock + Number(ms))
    return key ? 1 : 0
  }

  function wholeArguments(args: string[], per: number) {
    if (!args.length || args.length % per) {
      throw new Error('ERR wrong number of arguments')
    }
    return args
  }

  function fieldsOf(name: string) {
    const key = live(name)
    if (key?.fields) {
      return key.fields
    }
    const fields = new Map<string, string>()
    keys.set(name, { value: '', fields })
    return fields
  }

  function del(...names: string[]) {
    return names.filter(name => live(name) && keys.delete(name)).length
  }

  const redis = {
    down: false,
    time: {
      now: () => clock,
      advance(ms: number) {
        clock += ms
      },
    },
    messages: {
      get waiting() {
        return [...held.waiting]
      },
      hold() {
        held.on = true
      },
      deliver(which: (message: HeldMessage) => boolean = () => true) {
        take(which).forEach(hand)
      },
      drop(which: (message: HeldMessage) => boolean = () => true) {
        take(which)
      },
      release() {
        held.on = false
        redis.messages.deliver()
      },
    },
    restart() {
      keys = new Map()
      held.waiting = []
    },
    client(name: string) {
      const self = { channels: new Set<string>(), handlers: new Set<Handler>(), open: true }
      clients.set(name, self)
      const command = <T>(run: () => T) => (redis.down || !self.open) ? Promise.reject(new Error('Connection is closed.')) : Promise.resolve().then(run)
      return {
        get: (key: string) => command(() => live(key)?.value ?? null),
        set: (key: string, value: string, ...options: (string | number)[]) => command(() => {
          const flags = options.map(option => String(option).toUpperCase())
          const at = (flag: string) => flags.indexOf(flag)
          if ((at('NX') >= 0 && live(key)) || (at('XX') >= 0 && !live(key))) {
            return null
          }
          const ms = at('PX') >= 0 ? Number(options[at('PX') + 1]) : at('EX') >= 0 ? Number(options[at('EX') + 1]) * 1000 : undefined
          keys.set(key, { value: String(value), ...(ms !== undefined && { expires: clock + ms }) })
          return 'OK' as const
        }),
        del: (...names: string[]) => command(() => del(...names)),
        incr: (key: string) => command(() => {
          const value = live(key)?.value ?? '0'
          if (!/^-?\d+$/.test(value)) {
            throw new Error('ERR value is not an integer or out of range')
          }
          const next = Number(value) + 1
          keys.set(key, { ...live(key), value: String(next) })
          return next
        }),
        pexpire: (key: string, ms: number) => command(() => pexpire(key, ms)),
        hsetnx: (key: string, field: string, value: string) => command(() => {
          const fields = fieldsOf(key)
          return fields.has(field) ? 0 : (fields.set(field, String(value)), 1)
        }),
        hset: (key: string, ...pairs: string[]) => command(() => {
          wholeArguments(pairs, 2)
          const fields = fieldsOf(key)
          let added = 0
          for (let at = 0; at < pairs.length; at += 2) {
            added += fields.has(pairs[at]!) ? 0 : 1
            fields.set(pairs[at]!, String(pairs[at + 1]))
          }
          return added
        }),
        hget: (key: string, field: string) => command(() => live(key)?.fields?.get(field) ?? null),
        hdel: (key: string, ...fields: string[]) => command(() => {
          const found = live(key)?.fields
          const removed = wholeArguments(fields, 1).filter(field => found?.delete(field)).length
          found && !found.size && keys.delete(key)
          return removed
        }),
        hmget: (key: string, ...fields: string[]) => command(() => wholeArguments(fields, 1).map(field => live(key)?.fields?.get(field) ?? null)),
        pttl: (key: string) => command(() => {
          const found = live(key)
          return !found ? -2 : found.expires === undefined ? -1 : found.expires - clock
        }),
        eval: (script: string, count: number, ...rest: (string | number)[]) => command(() => {
          const match = SCRIPT.exec(script.replace(/\s+/g, ' ').trim().toLowerCase())
          if (!match || count !== 1) {
            throw new Error(`The fake Redis runs only the two lease scripts, not: ${script}`)
          }
          const [key, expected, ms] = rest.map(String) as [string, string, string?]
          if (live(key)?.value !== expected) {
            return 0
          }
          return match[1] === 'pexpire' ? pexpire(key, Number(ms)) : del(key)
        }),
        publish: (channel: string, message: string) => command(() => {
          const to = [...clients].filter(([, client]) => client.open && client.channels.has(channel)).map(([target]) => ({ channel, message, to: target }))
          held.on ? held.waiting.push(...to) : to.forEach(one => queueMicrotask(() => hand(one)))
          return to.length
        }),
        scan: (_cursor: string, ...args: (string | number)[]) => command((): [string, string[]] => {
          const matches = matchOf(args)
          return ['0', [...keys.keys()].filter(name => live(name) && matches(name))]
        }),
        subscribe: (...channels: string[]) => command(() => void channels.forEach(channel => self.channels.add(channel))),
        unsubscribe: (...channels: string[]) => command(() => void channels.forEach(channel => self.channels.delete(channel))),
        on(_event: 'message', handler: Handler) {
          self.handlers.add(handler)
        },
        off(_event: 'message', handler: Handler) {
          self.handlers.delete(handler)
        },
        quit: () => command(() => {
          self.open = false
          return 'OK' as const
        }),
      }
    },
  }
  return redis
}

export type FakeRedis = ReturnType<typeof createFakeRedis>
export type FakeRedisClient = ReturnType<FakeRedis['client']>
