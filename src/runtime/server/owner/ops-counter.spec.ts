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
  test('takes the ops\' records its rows hold, keeping its own for an op it recorded too', () => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    const bytes = (at: number) => new Uint8Array([at])
    counter.opRan({ ops: 2, saved: bytes(20), removed: bytes(20) })
    counter.seen(3, [], [{ ops: 1, saved: bytes(1), removed: bytes(1) }, { ops: 2, saved: bytes(2), removed: bytes(2) }])

    expect(counter.ran().map(({ ops, saved }) => [ops, saved[0]])).toEqual([[1, 1], [2, 20]])
  })

  test('keeps the ops\' records within 64 KB, dropping the oldest', () => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    const big = (ops: number) => ({ ops, saved: new Uint8Array(20_000), removed: new Uint8Array(1) })
    ;[1, 2, 3, 4].forEach(ops => counter.opRan(big(ops)))

    expect(counter.ran().map(({ ops }) => ops)).toEqual([2, 3, 4])
  })

  test('keeps what each of the latest eight ops removed and the state its save held, once each, oldest first, apart from its Deletes', () => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    const bytes = (at: number) => new Uint8Array([at])
    counter.deleted({ ops: 1, opId: 'op-1' })
    Array.from({ length: 10 }, (_, at) => counter.opRan({ ops: 10 - at, saved: bytes(at), removed: bytes(at) }))
    counter.opRan({ ops: 9, saved: bytes(99), removed: bytes(99) })

    expect([counter.ran().map(({ ops, saved }) => [ops, saved[0]]), counter.deletes()]).toEqual([[[3, 7], [4, 6], [5, 5], [6, 4], [7, 3], [8, 2], [9, 99], [10, 0]], [{ ops: 1, opId: 'op-1' }]])
  })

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

  test('keeps up to eight undone Deletes beside the eight that ran, dropping those older than the oldest that ran once eight have', () => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    const undone = (at: number) => ({ ops: at, opId: `undone-${at}`, undone: true as const })
    counter.seen(1, [undone(1)])
    ;[2, 3, 4, 5, 6, 7, 8, 9, 10].forEach(at => counter.deleted({ ops: at, opId: `ran-${at}` }))
    ;[11, 12, 13, 14, 15, 16, 17, 18, 19].forEach(at => counter.deleted(undone(at)))

    expect([counter.deletes().map(({ opId }) => opId), counter.kept().filter(one => one.undone).map(({ ops }) => ops)]).toEqual([[3, 4, 5, 6, 7, 8, 9, 10].map(at => `ran-${at}`), [12, 13, 14, 15, 16, 17, 18, 19]])
  })

  test('keeps a Delete undone though eight that ran came after it, until eight have', () => {
    const counter = createOpsCounter({ redis: redisCounting(), key: 'k' })
    counter.deleted({ ops: 1, opId: 'op-1', undone: true })
    ;[2, 3, 4, 5, 6, 7, 8].forEach(at => counter.deleted({ ops: at, opId: `ran-${at}` }))
    const before = counter.kept().length
    counter.deleted({ ops: 9, opId: 'ran-9' })

    expect([before, counter.kept().some(one => one.undone)]).toEqual([8, false])
  })
})
