// Links the site's servers through Redis when NUXT_CWA_REDIS_URL is set, so typing, leases and operations cross between them; without it, a lone server keeps them in this process, and Redis lost is told each time it is noticed, so the relays close their sessions.
import type { Extension } from '@hocuspocus/server'
import { HOCUSPOCUS_REDIS } from '../owner/hocuspocus'
import type { Redis, Subscriber } from '../owner/ports'
import { createLoneRedis } from './lone-redis'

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
  pub: { on: (event: 'error' | 'ready', listener: () => void) => unknown }
}

interface RedisClient extends Redis, Subscriber {
  status: string
  duplicate: () => RedisClient
  on: ((event: 'message', handler: (channel: string, message: string) => void) => unknown) & ((event: 'error', handler: () => void) => unknown)
  once: (event: 'ready' | 'error', handler: () => void) => unknown
}

function settled(client: RedisClient) {
  return client.status === 'ready'
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        client.once('ready', resolve)
        client.once('error', resolve)
      })
}

const HOOKS = ['onLoadDocument', 'afterLoadDocument', 'onChange', 'onAwarenessUpdate', 'beforeUnloadDocument', 'afterUnloadDocument', 'beforeBroadcastStateless'] as const
const RETRY_MS = 5000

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

export function keepEditingWithoutRedis(redis: RedisLike & Partial<Record<typeof HOOKS[number], Hook>>, { warn, isLoaded, back = () => {}, lost: told = () => {} }: {
  back?: () => void
  lost?: () => void
  warn: (message: string) => void
  isLoaded: (documentName: string, document: object) => boolean
}) {
  let away = false
  const unlinked = new Map<string, Payload>()
  const lost = () => {
    away || warn('Redis cannot be reached: typing on this server may not reach the other servers, or be saved, until Redis is back.')
    away = true
    told()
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

export async function linkServers(setting: RedisSetting, { warn, isLoaded, lost }: { warn: (message: string) => void, isLoaded: (documentName: string, document: object) => boolean, lost?: () => void }): Promise<{ redis: Redis, subscriber: Subscriber, extension?: Extension }> {
  const connection = redisConnection(setting)
  if (!connection) {
    return createLoneRedis()
  }
  const { Redis } = await import('@hocuspocus/extension-redis')
  const extension = new Redis({ ...connection, prefix: 'hocuspocus', ...HOCUSPOCUS_REDIS } as never)
  keepEditingWithoutRedis(extension as never, { warn, isLoaded, lost })
  const pub = (extension as unknown as { pub: RedisClient }).pub
  const [redis, subscriber] = [pub.duplicate(), pub.duplicate()]
  redis.on('error', () => {})
  subscriber.on('error', () => {})
  await Promise.all([settled(redis), settled(subscriber)])
  return { redis, subscriber, extension: extension as unknown as Extension }
}
