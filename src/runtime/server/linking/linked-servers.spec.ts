import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { keepEditingWithoutRedis, linkServers, redisConnection } from './linked-servers'

const clients = vi.hoisted(() => [] as (import('node:events').EventEmitter & { status: string })[])
vi.mock('@hocuspocus/extension-redis', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const client = () => {
    const made = Object.assign(new Emitter(), { status: 'connecting', duplicate: client })
    clients.push(made)
    return made
  }
  return { Redis: class { pub = client() } }
})

afterEach(() => {
  vi.useRealTimers()
})

function fakeRedis() {
  const pub = Object.assign(new EventEmitter(), { status: 'ready' })
  const extension = {
    pub,
    onLoadDocument: vi.fn(async (_: unknown) => {}),
    afterLoadDocument: vi.fn(async (_: unknown) => {}),
    onChange: vi.fn(async (_: unknown) => {}),
    onAwarenessUpdate: vi.fn(async (_: unknown) => {}),
    beforeUnloadDocument: vi.fn(async (_: unknown) => {}),
    afterUnloadDocument: vi.fn(async (_: unknown) => {}),
    beforeBroadcastStateless: vi.fn(async (_: unknown) => {}),
  }
  return extension
}

const down = Object.assign(new Error('Connection is closed.'), { name: 'Error' })

describe('which Redis, if any', () => {
  test('no setting means no Redis', () => {
    expect([redisConnection({}), redisConnection({ redisUrl: '' })]).toEqual([undefined, undefined])
  })

  test('the database comes from the URL, and a separate password wins over one in it', () => {
    expect([
      redisConnection({ redisUrl: 'redis://site-redis:6379/1', redisPassword: 'secret' }),
      redisConnection({ redisUrl: 'redis://:inurl@site-redis/1', redisPassword: '' }),
      redisConnection({ redisUrl: 'redis://user:inurl@site-redis:6380/2', redisPassword: 'secret' }),
    ]).toEqual([
      { host: 'site-redis', port: 6379, options: { db: 1, password: 'secret' } },
      { host: 'site-redis', port: 6379, options: { db: 1, password: 'inurl' } },
      { host: 'site-redis', port: 6380, options: { db: 2, password: 'secret', username: 'user' } },
    ].map(({ host, port, options }) => ({ host, port, options: expect.objectContaining(options) })))
  })

  test('rediss means TLS, and a password written with escapes is read as typed', () => {
    expect(redisConnection({ redisUrl: 'rediss://:p%40ss@site-redis/1' })).toEqual({ host: 'site-redis', port: 6379, options: expect.objectContaining({ db: 1, password: 'p@ss', tls: {} }) })
  })

  test('a command fails at once while Redis is away, so nothing waits on it', () => {
    expect(redisConnection({ redisUrl: 'redis://site-redis/1' })!.options).toEqual(expect.objectContaining({ enableOfflineQueue: false, maxRetriesPerRequest: 1 }))
  })
})

describe('editing carries on while Redis is away', () => {
  function linked() {
    const redis = fakeRedis()
    const original = { ...redis }
    const warn = vi.fn()
    const loaded = new Map<string, object>()
    const back = vi.fn()
    const lost = vi.fn()
    keepEditingWithoutRedis(redis as never, { warn, isLoaded: (name, document) => loaded.get(name) === document, back, lost })
    return { redis, original, warn, loaded, back, lost }
  }

  test('Redis being back is told at once, in the same turn, before anything it resyncs can land', () => {
    const { redis, back } = linked()

    redis.pub.emit('ready')

    expect(back).toHaveBeenCalledTimes(1)
  })

  test('13: Redis lost is told each time it is noticed, by a client\'s error or a failing step, so the relays close their sessions', async () => {
    const { redis, original, lost } = linked()

    redis.pub.emit('error', down)
    original.onChange.mockRejectedValueOnce(down)
    await redis.onChange({} as never)
    redis.pub.emit('ready')

    expect(lost).toHaveBeenCalledTimes(2)
  })

  test('a Redis failure in any step is not the editor\'s failure, and is reported once until Redis is back', async () => {
    const { redis, original, warn } = linked()
    for (const hook of ['onLoadDocument', 'afterLoadDocument', 'onChange', 'onAwarenessUpdate', 'beforeUnloadDocument', 'afterUnloadDocument', 'beforeBroadcastStateless'] as const) {
      original[hook].mockRejectedValueOnce(down)
      await expect(redis[hook]({ documentName: 'a', document: {} } as never)).resolves.toBeUndefined()
    }
    redis.pub.emit('error', down)
    expect(warn).toHaveBeenCalledTimes(1)

    redis.pub.emit('ready')
    original.onChange.mockRejectedValueOnce(down)
    await redis.onChange({} as never)
    expect(warn.mock.calls.map(([message]) => message)).toEqual([expect.stringMatching(/Redis/), expect.stringMatching(/back/), expect.stringMatching(/Redis/)])
  })

  test('a text opened while Redis was away is linked to the other servers once it is back, if it is still open', async () => {
    const { redis, original, loaded } = linked()
    const open = { documentName: 'open', document: {} }
    const closed = { documentName: 'closed', document: {} }
    loaded.set('open', open.document)
    original.onLoadDocument.mockRejectedValue(down)
    await redis.onLoadDocument(open)
    await redis.onLoadDocument(closed)
    original.onLoadDocument.mockReset()
    original.onLoadDocument.mockResolvedValue(undefined)

    redis.pub.emit('ready')
    await vi.waitFor(() => expect(original.afterLoadDocument).toHaveBeenCalled())

    expect([original.onLoadDocument.mock.calls.map(([payload]) => payload), original.afterLoadDocument.mock.calls.map(([payload]) => payload)]).toEqual([[open], [open]])
  })
})

test('with no Redis set, the servers are not linked and a lone server keeps its leases and channels in its own process', async () => {
  const lone = await linkServers({}, { warn: () => {}, isLoaded: () => false })
  const heard: string[] = []
  lone.subscriber.on('message', (_channel, message) => heard.push(message))
  await lone.subscriber.subscribe('site:op')
  await lone.redis.publish('site:op', 'hello')
  await new Promise(resolve => setTimeout(resolve, 0))

  expect([lone.extension, heard, await lone.redis.set('lease', 'a', 'PX', 1000, 'NX'), await lone.redis.set('lease', 'b', 'PX', 1000, 'NX')]).toEqual([undefined, ['hello'], 'OK', null])
})

test.each([['is ready', 'ready'], ['cannot be reached', 'error']])('with Redis set, the servers are linked only once each of its clients is ready or Redis cannot be reached, so no channel is asked for too soon, when Redis %s', async (_, event) => {
  clients.length = 0
  let linked = false
  const linking = linkServers({ redisUrl: 'redis://127.0.0.1:6390' }, { warn: () => {}, isLoaded: () => false }).then(() => linked = true)
  await vi.waitFor(() => expect(clients.length).toBe(3))
  clients[1]!.emit(event)
  await new Promise(resolve => setTimeout(resolve, 0))
  const early = linked
  clients[2]!.emit(event)
  await linking

  expect([early, linked]).toEqual([false, true])
})
