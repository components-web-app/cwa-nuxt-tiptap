// Links the site's servers through Redis when NUXT_CWA_REDIS_URL is set, so typing crosses between them at once; without it, or while Redis is away, each server carries on and saves still merge through the API.
import { randomUUID } from 'node:crypto'
import type { Extension, Hocuspocus } from '@hocuspocus/server'
import { CATCH_UP_MS, createCatchUp } from './peer-catch-up'
import { createRecordsLink } from './records-link'
import type { Bus } from './peer-catch-up'

export interface RedisSetting {
  redisUrl?: string
  redisPassword?: string
}

interface Connection {
  host: string
  port: number
  options: Record<string, unknown>
}

type Payload = { documentName: string, document: object }
type Hook = (payload: never) => Promise<unknown>

interface RedisLike {
  configuration: { lockTimeout: number }
  pub: { on: (event: 'error' | 'ready', listener: () => void) => unknown }
}

interface RedisClient {
  duplicate: () => RedisClient
  publish: (channel: string, message: string) => Promise<unknown>
  subscribe: (...channels: string[]) => Promise<unknown>
  pubsub: (command: 'NUMSUB', channel: string) => Promise<unknown>
  on: (event: 'message' | 'ready' | 'error', listener: (...args: never[]) => void) => unknown
}

export function busOf(client: RedisClient): Bus {
  const [out, sub] = [client.duplicate(), client.duplicate()]
  out.on('error', () => {})
  sub.on('error', () => {})
  return {
    publish: (channel, message) => out.publish(channel, message),
    async listen(handler, channels) {
      sub.on('message', handler as never)
      sub.on('ready', () => sub.subscribe(...channels).catch(() => {}))
      await sub.subscribe(...channels).catch(() => {})
    },
    subscribers: async channel => Number(((await out.pubsub('NUMSUB', channel)) as [string, number])[1]),
    ready: listener => sub.on('ready', listener),
  }
}

const HOOKS = ['onLoadDocument', 'afterLoadDocument', 'afterStoreDocument', 'onChange', 'onAwarenessUpdate', 'beforeUnloadDocument', 'afterUnloadDocument', 'beforeBroadcastStateless'] as const
const RETRY_MS = 5000
const LOCK_WAITS = 3

export function redisConnection({ redisUrl, redisPassword }: RedisSetting): Connection | undefined {
  if (!redisUrl) {
    return undefined
  }
  const url = new URL(redisUrl)
  const password = redisPassword || decodeURIComponent(url.password) || undefined
  const username = decodeURIComponent(url.username) || undefined
  return {
    host: url.hostname,
    port: Number(url.port) || 6379,
    options: {
      db: Number(url.pathname.slice(1)) || 0,
      ...(password ? { password } : {}),
      ...(username ? { username } : {}),
      ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (times: number) => Math.min(times * 200, RETRY_MS),
    },
  }
}

function isSkip(error: unknown) {
  return (error as Error | undefined)?.name === 'SkipFurtherHooksError'
}

export function keepEditingWithoutRedis(redis: RedisLike & Partial<Record<typeof HOOKS[number] | 'onStoreDocument', Hook>>, { warn, retryStore, isLoaded, alone, back = () => {} }: {
  back?: () => void
  warn: (message: string) => void
  retryStore: (payload: Payload) => void
  isLoaded: (documentName: string, document: object) => boolean
  alone: (document: object) => boolean
}) {
  let away = false
  const unlinked = new Map<string, Payload>()
  const lost = () => {
    away || warn('Redis cannot be reached: each server carries on alone, and others\' typing reaches it only after a save, until Redis is back.')
    away = true
  }

  for (const hook of HOOKS) {
    const original = redis[hook]?.bind(redis)
    redis[hook] = (async (payload: Payload) => {
      try {
        return await original!(payload as never)
      }
      catch {
        lost()
        hook === 'onLoadDocument' && unlinked.set(payload.documentName, payload)
      }
    }) as Hook
  }

  const store = redis.onStoreDocument?.bind(redis)
  const lockRunsOut = () => new Promise(resolve => setTimeout(resolve, redis.configuration.lockTimeout + 100))
  redis.onStoreDocument = (async (payload: Payload) => {
    try {
      for (let waits = 0; ; waits++) {
        try {
          return await store!(payload as never)
        }
        catch (error) {
          if (!isSkip(error) || waits === LOCK_WAITS || !alone(payload.document)) {
            throw error
          }
          await lockRunsOut()
        }
      }
    }
    catch (error) {
      if (isSkip(error)) {
        setTimeout(() => retryStore(payload), redis.configuration.lockTimeout + 100).unref?.()
        throw error
      }
      lost()
    }
  }) as Hook

  redis.pub.on('error', lost)
  redis.pub.on('ready', async () => {
    back()
    away && warn('Redis is back: the servers share typing again.')
    away = false
    const waiting = [...unlinked.values()]
    unlinked.clear()
    for (const payload of waiting.filter(({ documentName, document }) => isLoaded(documentName, document))) {
      await redis.onLoadDocument!(payload as never)
      await redis.afterLoadDocument!(payload as never)
    }
  })
  return redis
}

export async function linkServers(collaboration: Hocuspocus, setting: RedisSetting, { warn, retryStore, answeredCatchUp = () => {}, back = () => {} }: { warn: (message: string) => void, retryStore: (payload: Payload) => void, answeredCatchUp?: (name: string) => void, back?: () => void }) {
  const connection = redisConnection(setting)
  if (!connection) {
    return undefined
  }
  const { Redis } = await import('@hocuspocus/extension-redis')
  const redis = new Redis({ ...connection, prefix: 'hocuspocus' } as never)
  keepEditingWithoutRedis(redis as never, {
    warn,
    retryStore,
    isLoaded: (documentName, document) => collaboration.documents.get(documentName) === document,
    alone: document => !(document as { getConnectionsCount: () => number }).getConnectionsCount(),
    back,
  })
  const extensions: Extension[] = collaboration.configuration.extensions
  extensions.unshift(redis as unknown as Extension)
  await redis.onConfigure({ instance: collaboration } as never)
  const bus = busOf((redis as unknown as { pub: RedisClient }).pub)
  const [id, origin] = [randomUUID(), { source: 'redis' }]
  return { catchUp: createCatchUp(bus, id, name => collaboration.documents.get(name), origin, CATCH_UP_MS, answeredCatchUp), records: createRecordsLink(bus, id, origin) }
}
