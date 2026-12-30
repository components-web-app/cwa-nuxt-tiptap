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

  test('keeps the latest eight Deletes its rows record or its owner runs, each once, oldest first, for every row it writes after', () => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    counter.seen(5, [{ ops: 3, opId: 'op-3' }, { ops: 5, opId: 'op-5', notice: 'Deleted by Ann' }])
    counter.seen(4, [{ ops: 1, opId: 'op-1' }, { ops: 5, opId: 'op-5', notice: 'Deleted by Ann' }])
    ;[6, 7, 8, 9, 10, 11].forEach(at => counter.deleted({ ops: at, opId: `op-${at}` }))

    expect(counter.deletes()).toEqual([{ ops: 3, opId: 'op-3' }, { ops: 5, opId: 'op-5', notice: 'Deleted by Ann' }, ...[6, 7, 8, 9, 10, 11].map(at => ({ ops: at, opId: `op-${at}` }))])
  })

  test.each([
    ['before', true],
    ['after', false],
  ])('keeps a Delete undone over its other copy heard %s it, for every row it writes, and names it as run nowhere else', (_order, undoneFirst) => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    const ran = { ops: 3, opId: 'op-3' }
    const copies = undoneFirst ? [[{ ...ran, undone: true as const }], [ran]] : [[ran], [{ ...ran, undone: true as const }]]
    copies.forEach(also => counter.seen(3, also))

    expect([counter.kept(), counter.deletes()]).toEqual([[{ ...ran, undone: true }], []])
  })
})
