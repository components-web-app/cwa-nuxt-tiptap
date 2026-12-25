import { expect, test } from 'vitest'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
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
