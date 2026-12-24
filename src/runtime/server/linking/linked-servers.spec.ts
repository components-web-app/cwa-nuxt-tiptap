import { Document, Hocuspocus } from '@hocuspocus/server'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { busOf, keepEditingWithoutRedis, redisConnection } from './linked-servers'
import { createCatchUp } from './peer-catch-up'

afterEach(() => {
  vi.useRealTimers()
})

const skipped = () => Object.assign(new (class extends Error {})('Another instance is already storing this document'), { name: 'SkipFurtherHooksError' })

function fakeRedis() {
  const pub = Object.assign(new EventEmitter(), { status: 'ready' })
  const extension = {
    configuration: { lockTimeout: 1000 },
    pub,
    onLoadDocument: vi.fn(async (_: unknown) => {}),
    afterLoadDocument: vi.fn(async (_: unknown) => {}),
    onStoreDocument: vi.fn(async (_: unknown) => {}),
    afterStoreDocument: vi.fn(async (_: unknown) => {}),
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
    const retryStore = vi.fn()
    const loaded = new Map<string, object>()
    const back = vi.fn()
    keepEditingWithoutRedis(redis as never, { warn, retryStore, isLoaded: (name, document) => loaded.get(name) === document, alone: () => false, back })
    return { redis, original, warn, retryStore, loaded, back }
  }

  test('Redis being back is told at once, in the same turn, before anything it resyncs can land', () => {
    const { redis, back } = linked()

    redis.pub.emit('ready')

    expect(back).toHaveBeenCalledTimes(1)
  })

  test('a Redis failure in any step is not the editor\'s failure, and is reported once until Redis is back', async () => {
    const { redis, original, warn } = linked()
    for (const hook of ['onLoadDocument', 'afterLoadDocument', 'onStoreDocument', 'afterStoreDocument', 'onChange', 'onAwarenessUpdate', 'beforeUnloadDocument', 'afterUnloadDocument', 'beforeBroadcastStateless'] as const) {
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

  test('a save another server is already making is skipped, as Hocuspocus asks even from a minified build, and tried again once its lock has run out', async () => {
    vi.useFakeTimers()
    const { redis, original, retryStore } = linked()
    const payload = { documentName: 'a', document: {} }
    const skip = skipped()
    original.onStoreDocument.mockRejectedValueOnce(skip)

    await expect(redis.onStoreDocument(payload)).rejects.toBe(skip)
    expect(retryStore).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1200)

    expect(retryStore).toHaveBeenCalledWith(payload)
  })
})

test('a save skipped while another server holds the lock, with nobody left on the text, waits for the lock and is made before the text unloads', async () => {
  const redis = fakeRedis()
  redis.configuration.lockTimeout = 50
  redis.onStoreDocument.mockRejectedValueOnce(skipped())
  const saved: string[] = []
  const hocuspocus = new Hocuspocus({ quiet: true, extensions: [redis as never], async onStoreDocument({ document }) {
    saved.push(document.getText('t').toString())
  } })
  keepEditingWithoutRedis(redis as never, {
    warn: () => {},
    retryStore: ({ documentName, document }) => hocuspocus.documents.get(documentName) === document && hocuspocus.storeDocumentHooks(document as Document, { document } as never, true),
    isLoaded: (documentName, document) => hocuspocus.documents.get(documentName) === document,
    alone: document => !(document as Document).getConnectionsCount(),
  })
  const connection = await hocuspocus.openDirectConnection('text')
  await connection.transact(doc => doc.getText('t').insert(0, 'typed'))
  await connection.disconnect()
  await vi.waitFor(() => expect(hocuspocus.documents.size).toBe(0))
  await new Promise(resolve => setTimeout(resolve, 200))

  expect(saved).toEqual(['typed'])
})

test('a server asking the others for a text while Redis is down waits for nothing', async () => {
  const refused = () => Promise.reject(new Error('Connection is closed.'))
  const client = { duplicate: () => client, publish: refused, subscribe: refused, pubsub: refused, on: () => client }
  const doc = new Document('text')
  const started = Date.now()

  await createCatchUp(busOf(client as never), 'a', () => doc, 'redis')('text', doc)

  expect(Date.now() - started).toBeLessThan(500)
})
