import { describe, expect, test } from 'vitest'
import { createLease, LEASE_MS } from '../owner/lease'
import { createLoneRedis } from './lone-redis'

function lone() {
  let now = 0
  const timers: { at: number, run: () => void }[] = []
  const clock = {
    now: () => now,
    after(ms: number, run: () => void) {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => timers.splice(timers.indexOf(timer), 1)
    },
  }
  const { redis, subscriber, size } = createLoneRedis(() => now)
  const advance = async (ms: number) => {
    for (let left = ms; left > 0; left -= Math.min(left, 1000)) {
      now += Math.min(left, 1000)
      for (const timer of timers.filter(({ at }) => at <= now)) {
        timers.splice(timers.indexOf(timer), 1)
        timer.run()
      }
      await new Promise(resolve => setTimeout(resolve, 0))
    }
  }
  return { redis, subscriber, size, clock, advance }
}

describe('the Redis of a lone server', () => {
  test('a lease taken once is held, renewed while it is ours and released only by us', async () => {
    const { redis, clock, advance } = lone()
    const lost: string[] = []
    const one = createLease({ redis, clock, key: 'site:owner:text', termKey: 'site:term:text', server: 'one', lost: () => lost.push('one') })
    const two = createLease({ redis, clock, key: 'site:owner:text', termKey: 'site:term:text', server: 'two', lost: () => lost.push('two') })

    const terms = [await one.take(), await two.take()]
    await advance(LEASE_MS * 2)
    const held = [one.acting(), await redis.get('site:owner:text')]
    await one.release()

    expect([terms, held, await redis.get('site:owner:text'), lost, await two.take()]).toEqual([[1, undefined], [true, 'one:1'], null, [], 3])
  })

  test('a key set to expire is gone once its time is up', async () => {
    const { redis, advance } = lone()
    await redis.set('site:here:text:one', 'rooms', 'PX', 10_000)
    await advance(9_999)
    const before = await redis.get('site:here:text:one')
    await advance(1)

    expect([before, await redis.get('site:here:text:one')]).toEqual(['rooms', null])
  })

  test('expired keys nobody reads again are dropped from memory by the next write a minute on, and live ones kept', async () => {
    const { redis, size, advance } = lone()
    await Promise.all(['one', 'two', 'three'].map(name => redis.set(`site:session:${name}`, 'x', 'PX', 1000)))
    await redis.set('site:lease', 'ours', 'PX', 600_000)
    await advance(30_000)
    await redis.set('site:other', 'y')
    const soon = size()
    await advance(30_000)
    await redis.set('site:other', 'z')

    expect([soon, size(), await redis.get('site:lease')]).toEqual([5, 2, 'ours'])
  })

  test('a scan finds every live key its pattern matches, with the pattern\'s escaped glob characters taken as they are', async () => {
    const { redis, advance } = lone()
    await redis.set('site:here:/c/[1]*#html:one', 'rooms')
    await redis.set('site:here:/c/[1]*#html:two', 'rooms', 'PX', 1000)
    await redis.set('site:here:/c/1x#html:three', 'rooms')
    await redis.set('site:here:/c/[1]*#html:four', 'rooms', 'PX', 10)
    await advance(500)

    expect(await redis.scan('0', 'MATCH', 'site:here:/c/\\[1\\]\\*#html:*', 'COUNT', 1000)).toEqual(['0', ['site:here:/c/[1]*#html:one', 'site:here:/c/[1]*#html:two']])
  })

  test('a message is heard on a channel only while it is subscribed to', async () => {
    const { redis, subscriber } = lone()
    const heard: string[] = []
    subscriber.on('message', (channel, message) => heard.push(`${channel} ${message}`))
    await subscriber.subscribe('site:op:text')
    const published = await redis.publish('site:op:text', 'lock')
    await new Promise(resolve => setTimeout(resolve, 0))
    await subscriber.unsubscribe('site:op:text')
    await redis.publish('site:op:text', 'unlock')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect([published, heard]).toEqual([1, ['site:op:text lock']])
  })

  test('a message on a lone server is never taken for its subscriber reconnecting', async () => {
    const { redis, subscriber } = createLoneRedis()
    const ready: string[] = []
    subscriber.on('ready', () => ready.push('ready'))
    await subscriber.subscribe('site:op:text')
    await redis.publish('site:op:text', 'lock')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(ready).toEqual([])
  })
})
