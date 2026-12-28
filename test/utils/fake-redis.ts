// An in-memory Redis for the owner's lease, its term and its channels: keys with expiry on a fake clock and a scan of them by pattern, pub/sub with its subscribers counted, whose messages can be held, dropped or reordered, clients that lose their connection and get it back with their channels, a restart that loses every key and connection, the two lease scripts and the term raise.
import { matchOf } from '../../src/runtime/server/linking/lone-redis'
import { RAISE } from '../../src/runtime/server/owner/term'

type Handler = (channel: string, message: string) => void

export interface HeldMessage { channel: string, message: string, to: string }

interface Key { value: string, expires?: number }

const SCRIPT = /^if redis\.call\(\s*['"]get['"]\s*,\s*keys\[1\]\s*\)\s*==\s*argv\[1\]\s*then\s*return redis\.call\(\s*['"](pexpire|del)['"]\s*,\s*keys\[1\]\s*(,\s*argv\[2\]\s*)?\)\s*else\s*return 0\s*end$/

export function createFakeRedis() {
  let clock = 0
  let keys = new Map<string, Key>()
  const clients = new Map<string, { channels: Set<string>, handlers: Set<Handler>, ready: Set<() => void>, open: boolean, connected: boolean }>()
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
    client?.open && client.connected && client.channels.has(channel) && client.handlers.forEach(handler => handler(channel, message))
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
    disconnect(which: (name: string) => boolean) {
      const names = [...clients.keys()].filter(which)
      names.forEach(name => clients.get(name)!.connected = false)
      take(({ to }) => names.includes(to))
    },
    reconnect(which: (name: string) => boolean) {
      ;[...clients].filter(([name, client]) => which(name) && !client.connected).forEach(([, client]) => {
        client.connected = true
        client.ready.forEach(handler => handler())
      })
    },
    restart() {
      keys = new Map()
      const up = new Set([...clients].filter(([, client]) => client.open && client.connected).map(([name]) => name))
      redis.disconnect(name => up.has(name))
      redis.reconnect(name => up.has(name))
    },
    client(name: string) {
      const self = { channels: new Set<string>(), handlers: new Set<Handler>(), ready: new Set<() => void>(), open: true, connected: true }
      clients.set(name, self)
      const command = <T>(run: () => T) => (redis.down || !self.open || !self.connected) ? Promise.reject(new Error('Connection is closed.')) : Promise.resolve().then(run)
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
        pttl: (key: string) => command(() => {
          const found = live(key)
          return !found ? -2 : found.expires === undefined ? -1 : found.expires - clock
        }),
        eval: (script: string, count: number, ...rest: (string | number)[]) => command(() => {
          if (script === RAISE && count === 1) {
            const [key, floor] = [String(rest[0]), Number(rest[1])]
            if (Number(live(key)?.value ?? 0) >= floor) {
              return 0
            }
            keys.set(key, { value: String(floor) })
            return 'OK'
          }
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
          const to = [...clients].filter(([, client]) => client.open && client.connected && client.channels.has(channel)).map(([target]) => ({ channel, message, to: target }))
          held.on ? held.waiting.push(...to) : to.forEach(one => queueMicrotask(() => hand(one)))
          return to.length
        }),
        scan: (_cursor: string, ...args: (string | number)[]) => command((): [string, string[]] => {
          const matches = matchOf(args)
          return ['0', [...keys.keys()].filter(name => live(name) && matches(name))]
        }),
        pubsub: (_numsub: 'NUMSUB', channel: string) => command((): [string, number] => [channel, [...clients.values()].filter(client => client.open && client.connected && client.channels.has(channel)).length]),
        subscribe: (...channels: string[]) => command(() => void channels.forEach(channel => self.channels.add(channel))),
        unsubscribe: (...channels: string[]) => command(() => void channels.forEach(channel => self.channels.delete(channel))),
        on(event: 'message' | 'ready', handler: Handler) {
          event === 'message' ? self.handlers.add(handler) : self.ready.add(handler as () => void)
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
