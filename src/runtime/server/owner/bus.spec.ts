import { expect, test } from 'vitest'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock, settled } from '../../../../test/utils/fake-clock'
import { deferred } from '../../../../test/utils/deferred'
import { createBus } from './bus'

test('a channel listened to before Redis can be reached is listened to once it can, so messages sent to it are heard', async () => {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const bus = createBus(redis.client('pub') as never, redis.client('sub') as never, clock)
  const heard: string[] = []
  redis.down = true
  await bus.listen('relay', message => heard.push(message))

  redis.down = false
  await clock.advance(5000)
  await bus.publish('relay', 'write')
  await clock.advance(0)

  expect(heard).toEqual(['write'])
})

test('a subscriber that reconnects reports a gap, since what Redis sent while it was away is lost', async () => {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const bus = createBus(redis.client('pub') as never, redis.client('sub') as never, clock)
  const gaps: string[] = []
  bus.onGap(() => gaps.push('gap'))
  await bus.listen('relay', () => {})

  redis.disconnect(name => name === 'sub')
  await clock.advance(1000)
  const away = [...gaps]
  redis.reconnect(name => name === 'sub')
  await clock.advance(0)

  expect([away, gaps]).toEqual([[], ['gap']])
})

test('a channel listened to again after Redis refused it reports a gap once it is heard', async () => {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const bus = createBus(redis.client('pub') as never, redis.client('sub') as never, clock)
  const gaps: string[] = []
  bus.onGap(() => gaps.push('gap'))
  redis.down = true
  await bus.listen('relay', () => {})
  await clock.advance(1000)
  const refused = [...gaps]

  redis.down = false
  await clock.advance(1000)

  expect([refused, gaps]).toEqual([[], ['gap']])
})

test('a channel heard at the first asking reports no gap', async () => {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const bus = createBus(redis.client('pub') as never, redis.client('sub') as never, clock)
  const gaps: string[] = []
  bus.onGap(() => gaps.push('gap'))

  await bus.listen('relay', () => {})
  await clock.advance(5000)

  expect(gaps).toEqual([])
})

test('a gap is no longer reported to a listener that stopped listening for one', async () => {
  const redis = createFakeRedis()
  const clock = createFakeClock(redis)
  const bus = createBus(redis.client('pub') as never, redis.client('sub') as never, clock)
  const gaps: string[] = []
  const stop = bus.onGap(() => gaps.push('first'))
  bus.onGap(() => gaps.push('second'))

  stop()
  redis.disconnect(name => name === 'sub')
  redis.reconnect(name => name === 'sub')
  await clock.advance(0)

  expect(gaps).toEqual(['second'])
})

test('a reconnected subscriber reports its gap only once Redis has confirmed each channel to it again, so nothing sent in answer to it is missed', async () => {
  const confirmed = deferred()
  const handlers: { ready?: () => void } = {}
  const asked: string[] = []
  const subscriber = {
    subscribe: async (channel: string) => {
      asked.push(channel)
      asked.length > 1 && await confirmed.promise
    },
    unsubscribe: async () => {},
    on: (event: string, handler: () => void) => event === 'ready' && (handlers.ready = handler),
  }
  const bus = createBus(createFakeRedis().client('pub') as never, subscriber as never, { after: () => () => {} })
  const gaps: string[] = []
  bus.onGap(() => gaps.push('gap'))
  await bus.listen('relay', () => {})

  handlers.ready!()
  await settled()
  const unconfirmed = [...gaps]
  confirmed.resolve()
  await settled()

  expect([asked, unconfirmed, gaps]).toEqual([['relay', 'relay'], [], ['gap']])
})
