import { describe, expect, test } from 'vitest'
import { RAISE } from '../src/runtime/server/owner/term'
import { createFakeRedis } from './utils/fake-redis'

const COMPARE_AND_EXPIRE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`
const COMPARE_AND_DELETE = `if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end`

const settled = () => new Promise(resolve => setTimeout(resolve, 0))

describe('the fake Redis: keys', () => {
  test('SET NX PX takes a free key only, until its time runs out on the fake clock', async () => {
    const redis = createFakeRedis()
    const [a, b] = [redis.client('a'), redis.client('b')]

    const taken = [await a.set('site:owner:t', 'a:1', 'NX', 'PX', 15000), await b.set('site:owner:t', 'b:2', 'PX', 15000, 'NX')]
    redis.time.advance(14999)
    const before = [await b.set('site:owner:t', 'b:2', 'NX', 'PX', 15000), await b.get('site:owner:t')]
    redis.time.advance(1)
    const after = [await b.get('site:owner:t'), await b.set('site:owner:t', 'b:2', 'NX', 'PX', 15000), await a.get('site:owner:t')]

    expect([taken, before, after]).toEqual([['OK', null], [null, 'a:1'], [null, 'OK', 'b:2']])
  })

  test('PEXPIRE renews a live key and not a gone one, and PTTL tells the time left', async () => {
    const redis = createFakeRedis()
    const a = redis.client('a')
    await a.set('k', 'v', 'PX', 1000)
    redis.time.advance(900)

    const renewed = await a.pexpire('k', 1000)
    redis.time.advance(900)
    const left = await a.pttl('k')
    redis.time.advance(100)

    expect([renewed, left, await a.pttl('k'), await a.pexpire('k', 1000), await a.set('plain', 'v'), await a.pttl('plain')]).toEqual([1, 100, -2, 0, 'OK', -1])
  })

  test('INCR counts from nothing, keeps a key\'s expiry, and refuses a value that is not a whole number', async () => {
    const a = createFakeRedis().client('a')
    const counted = [await a.incr('site:term:t'), await a.incr('site:term:t')]
    await a.set('text', 'x')
    await a.set('expiring', '5', 'PX', 1000)
    await a.incr('expiring')

    expect([counted, await a.pttl('expiring'), await a.incr('text').catch((error: Error) => error.message)]).toEqual([[1, 2], 1000, 'ERR value is not an integer or out of range'])
  })

  test('DEL removes the keys it names and counts those that were there', async () => {
    const a = createFakeRedis().client('a')
    await a.set('one', '1')
    await a.set('two', '2')

    expect([await a.del('one', 'two', 'three'), await a.get('one')]).toEqual([2, null])
  })

  test('a restart loses every key, the term counter included', async () => {
    const redis = createFakeRedis()
    const a = redis.client('a')
    await a.incr('site:term:t')
    await a.set('site:owner:t', 'a:1')

    redis.restart()

    expect([await a.get('site:owner:t'), await a.incr('site:term:t')]).toEqual([null, 1])
  })

  test('a restart drops every connection and gives it back, so every client hears ready', async () => {
    const redis = createFakeRedis()
    const heard: string[] = []
    redis.client('a').on('ready', () => heard.push('a ready'))
    redis.client('b').on('ready', () => heard.push('b ready'))

    redis.restart()

    expect(heard).toEqual(['a ready', 'b ready'])
  })

  test('while Redis is down every command fails', async () => {
    const redis = createFakeRedis()
    redis.down = true

    expect(await redis.client('a').get('k').catch((error: Error) => error.message)).toBe('Connection is closed.')
  })
})

describe('the fake Redis: the two lease scripts', () => {
  test('compare-and-expire renews only the holder\'s own value', async () => {
    const redis = createFakeRedis()
    const a = redis.client('a')
    await a.set('lease', 'a:1', 'PX', 1000)

    const theirs = await a.eval(COMPARE_AND_EXPIRE, 1, 'lease', 'b:2', 15000)
    const ours = await a.eval(COMPARE_AND_EXPIRE, 1, 'lease', 'a:1', 15000)

    expect([theirs, ours, await a.pttl('lease')]).toEqual([0, 1, 15000])
  })

  test('compare-and-delete releases only the holder\'s own value', async () => {
    const redis = createFakeRedis()
    const a = redis.client('a')
    await a.set('lease', 'a:1')

    const theirs = await a.eval(COMPARE_AND_DELETE, 1, 'lease', 'b:2')
    const kept = await a.get('lease')
    const ours = await a.eval(COMPARE_AND_DELETE, 1, 'lease', 'a:1')

    expect([theirs, kept, ours, await a.get('lease')]).toEqual([0, 'a:1', 1, null])
  })

  test('a renewal after the lease expired and was taken by another never takes it back', async () => {
    const redis = createFakeRedis()
    const [a, b] = [redis.client('a'), redis.client('b')]
    await a.set('lease', 'a:1', 'NX', 'PX', 15000)
    redis.time.advance(15000)
    await b.set('lease', 'b:2', 'NX', 'PX', 15000)

    expect([await a.eval(COMPARE_AND_EXPIRE, 1, 'lease', 'a:1', 15000), await a.get('lease')]).toEqual([0, 'b:2'])
  })

  test('any other script is refused', async () => {
    const a = createFakeRedis().client('a')

    expect(await a.eval(`return redis.call('flushall')`, 0).catch(() => 'refused')).toBe('refused')
  })
})

describe('the fake Redis: the term raise', () => {
  test('sets the term counter to the number given only when that is higher, and from nothing', async () => {
    const a = createFakeRedis().client('a')
    const fresh = await a.eval(RAISE, 1, 'site:term:t', 3)
    const lower = await a.eval(RAISE, 1, 'site:term:t', 2)
    const same = await a.eval(RAISE, 1, 'site:term:t', 3)
    const kept = await a.get('site:term:t')
    const higher = await a.eval(RAISE, 1, 'site:term:t', 7)

    expect([fresh, lower, same, kept, higher, await a.get('site:term:t'), await a.incr('site:term:t')]).toEqual(['OK', 0, 0, '3', 'OK', '7', 8])
  })
})

describe('the fake Redis: pub/sub', () => {
  test('a message reaches each client subscribed to its channel, and no other', async () => {
    const redis = createFakeRedis()
    const [a, b, c] = [redis.client('a'), redis.client('b'), redis.client('c')]
    const heard: string[] = []
    for (const [name, client] of [['b', b], ['c', c]] as const) {
      client.on('message', (channel, message) => heard.push(`${name} ${channel} ${message}`))
    }
    await b.subscribe('site:op:t')
    await c.subscribe('site:relay:c')

    const receivers = await a.publish('site:op:t', 'lock')
    await settled()

    expect([receivers, heard]).toEqual([1, ['b site:op:t lock']])
  })

  test('an unsubscribed or quit client hears nothing more', async () => {
    const redis = createFakeRedis()
    const [a, b, c] = [redis.client('a'), redis.client('b'), redis.client('c')]
    const heard: string[] = []
    b.on('message', (_channel, message) => heard.push(`b ${message}`))
    c.on('message', (_channel, message) => heard.push(`c ${message}`))
    await b.subscribe('ch')
    await c.subscribe('ch')
    await b.unsubscribe('ch')
    await c.quit()

    expect([await a.publish('ch', 'x'), await settled().then(() => heard)]).toEqual([0, []])
  })

  test('held messages wait until delivered, and can be dropped or delivered out of order', async () => {
    const redis = createFakeRedis()
    const [a, b] = [redis.client('a'), redis.client('b')]
    const heard: string[] = []
    b.on('message', (_channel, message) => heard.push(message))
    await b.subscribe('ch')
    redis.messages.hold()

    for (const message of ['one', 'two', 'three', 'four']) {
      await a.publish('ch', message)
    }
    await settled()
    const waited = [...heard]
    redis.messages.drop(({ message }) => message === 'two')
    redis.messages.deliver(({ message }) => message === 'four')
    const reordered = [...heard]
    redis.messages.release()

    expect([waited, reordered, heard, redis.messages.waiting]).toEqual([[], ['four'], ['four', 'one', 'three'], []])
  })

  test('a held message names its channel and the client it is for', async () => {
    const redis = createFakeRedis()
    const b = redis.client('b')
    await b.subscribe('ch')
    redis.messages.hold()

    await redis.client('a').publish('ch', 'x')

    expect(redis.messages.waiting).toEqual([{ channel: 'ch', message: 'x', to: 'b' }])
  })

  test('a message held while Redis restarts is lost', async () => {
    const redis = createFakeRedis()
    const b = redis.client('b')
    const heard: string[] = []
    b.on('message', (_channel, message) => heard.push(message))
    await b.subscribe('ch')
    redis.messages.hold()
    await redis.client('a').publish('ch', 'x')

    redis.restart()
    redis.messages.release()

    expect(await settled().then(() => heard)).toEqual([])
  })

  test('a client that loses its connection misses what is sent meanwhile, its commands fail, and once back it hears ready and its channels again', async () => {
    const redis = createFakeRedis()
    const [a, b, c] = [redis.client('a'), redis.client('b'), redis.client('c')]
    const heard: string[] = []
    b.on('message', (_channel, message) => heard.push(`b ${message}`))
    c.on('message', (_channel, message) => heard.push(`c ${message}`))
    b.on('ready', () => heard.push('b ready'))
    c.on('ready', () => heard.push('c ready'))
    await b.subscribe('ch')
    await c.subscribe('ch')
    redis.messages.hold()
    await a.publish('ch', 'in flight')

    redis.disconnect(name => name === 'b')
    const failed = await b.get('k').catch((error: Error) => error.message)
    await a.publish('ch', 'missed')
    redis.messages.release()
    redis.reconnect(name => name === 'b')
    await a.publish('ch', 'after')
    await settled()

    expect([failed, heard]).toEqual(['Connection is closed.', ['c in flight', 'c missed', 'b ready', 'b after', 'c after']])
  })

  test('PUBSUB NUMSUB counts the clients subscribed to a channel that are connected now', async () => {
    const redis = createFakeRedis()
    const [a, b, c] = [redis.client('a'), redis.client('b'), redis.client('c')]
    await b.subscribe('ch')
    await c.subscribe('ch')
    const both = await a.pubsub('NUMSUB', 'ch')
    redis.disconnect(name => name === 'c')

    expect([both, await a.pubsub('NUMSUB', 'ch'), await a.pubsub('NUMSUB', 'other')]).toEqual([['ch', 2], ['ch', 1], ['other', 0]])
  })
})
