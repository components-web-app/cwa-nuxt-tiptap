import { describe, expect, test } from 'vitest'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { ACTING_MS, createLease } from './lease'
import type { Redis } from './ports'

const KEY = 'site:owner:text'

function world({ lands, answerAfter = 0, unread = false }: { lands: boolean, answerAfter?: number, unread?: boolean }) {
  const fake = createFakeRedis()
  const clock = createFakeClock(fake)
  const client = fake.client('a')
  const redis: Redis = {
    ...client,
    async set(...args) {
      lands && await client.set(...args)
      answerAfter && await new Promise(resolve => clock.after(answerAfter, () => resolve(undefined)))
      throw new Error('Command timed out')
    },
    get: key => unread ? Promise.reject(new Error('Connection is closed.')) : client.get(key),
  }
  const lease = createLease({ redis, clock, key: KEY, termKey: 'site:term:text', server: 'a', lost: () => {} })
  return { fake, clock, lease, other: fake.client('b') }
}

describe('the term', () => {
  test('a lease whose answer to taking it is lost is read back, and held only when Redis holds this server\'s value', async () => {
    const landed = world({ lands: true })
    const taken = await landed.lease.take()
    await landed.clock.advance(20_000)
    const free = world({ lands: false })
    const notTaken = await free.lease.take()
    const theirs = world({ lands: false })
    await theirs.other.set(KEY, 'b:7', 'PX', 60_000)
    const notOurs = await theirs.lease.take()
    const unread = world({ lands: true, unread: true })
    const notRead = await unread.lease.take()

    expect([
      [taken, landed.lease.acting(), await landed.other.get(KEY)],
      [notTaken, free.lease.acting(), await free.other.get(KEY)],
      [notOurs, theirs.lease.acting(), await theirs.other.get(KEY)],
      [notRead, unread.lease.acting()],
    ]).toEqual([[1, true, 'a:1'], [undefined, false, null], [undefined, false, 'b:7'], [undefined, false]])
  })

  test('a lease read back after a lost answer runs out counted from when it was asked for', async () => {
    const { fake, clock, lease } = world({ lands: true, answerAfter: 3000 })
    const asked = clock.now()
    const taking = lease.take()
    await clock.advance(3000)
    const term = await taking
    fake.down = true
    await clock.advance(asked + ACTING_MS - 1 - clock.now())
    const before = lease.acting()
    await clock.advance(1)

    expect([term, before, lease.acting()]).toEqual([1, true, false])
  })
})
