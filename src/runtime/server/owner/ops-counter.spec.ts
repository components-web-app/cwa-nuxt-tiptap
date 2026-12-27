import { describe, expect, test } from 'vitest'
import { createOpsCounter } from './ops-counter'

function redisCounting(start = 0) {
  let count = start
  let down = false
  return {
    get: async () => (down ? Promise.reject(new Error('down')) : String(count)),
    incr: async () => {
      if (down) {
        throw new Error('down')
      }
      return ++count
    },
    fail: () => {
      down = true
    },
  }
}

describe('the count of a text\'s operations', () => {
  test('goes up by one for each operation, from Redis', async () => {
    const counter = createOpsCounter({ redis: redisCounting(4), key: 'k' })

    expect([await counter.next(), await counter.next(), counter.ops()]).toEqual([5, 6, 6])
  })

  test('starts above the highest count any row records, though Redis counts lower, as a lone server\'s does', async () => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    counter.seen(7)
    counter.seen(3)

    expect([counter.ops(), await counter.next(), await counter.next()]).toEqual([7, 8, 9])
  })

  test('starts at the count Redis holds, though no row records the last op, as when it aborted', async () => {
    const counter = createOpsCounter({ redis: redisCounting(9), key: 'k' })
    counter.seen(4)
    await counter.counted()

    expect(counter.ops()).toBe(9)
  })

  test('ignores a count in Redis that is not a number', async () => {
    const counter = createOpsCounter({ redis: { ...redisCounting(), get: async () => 'x' }, key: 'k' })
    counter.seen(4)
    await counter.counted()

    expect([counter.ops(), await counter.next()]).toEqual([4, 5])
  })

  test('starts from its rows alone while Redis is away', async () => {
    const redis = redisCounting(9)
    redis.fail()
    const counter = createOpsCounter({ redis, key: 'k' })
    counter.seen(4)
    await counter.counted()

    expect(counter.ops()).toBe(4)
  })

  test('never gives a number twice or goes down while Redis is away', async () => {
    const redis = redisCounting(2)
    const counter = createOpsCounter({ redis, key: 'k' })
    await counter.next()
    redis.fail()

    expect([await counter.next(), await counter.next()]).toEqual([4, 5])
  })
})
