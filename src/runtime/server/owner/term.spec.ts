import { describe, expect, test } from 'vitest'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createFakeClock } from '../../../../test/utils/fake-clock'
import { ACTING_MS, createLease, LEASE_MS } from './lease'
import type { Redis } from './ports'
import { createTerm, RAISE, Stopped } from './term'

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

function termWorld() {
  const fake = createFakeRedis()
  const clock = createFakeClock(fake)
  const term = createTerm({ redis: fake.client('a'), clock, names: { lease: KEY, term: 'site:term:text' }, server: 'a', lost: () => {} })
  return { fake, clock, term, other: fake.client('b') }
}

function later<T>() {
  let settle!: (value: T) => void
  let fail!: (error: unknown) => void
  const pending = new Promise<T>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  return { pending, settle, fail }
}

const outcome = (pending: Promise<unknown>) => pending.then(value => ['value', value], error => [error instanceof Stopped ? 'stopped' : 'error', error instanceof Stopped ? undefined : String(error)])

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

  test('an answer that settles after the term ended is never taken', async () => {
    const held = termWorld()
    await held.term.take()
    const kept = later<string>()
    const keeping = outcome(held.term.answer(kept.pending))
    const refused = later<string>()
    const refusing = outcome(held.term.answer(refused.pending))
    kept.settle('kept')
    refused.fail(new Error('refused'))
    const stood = termWorld()
    await stood.term.take()
    const late = later<string>()
    const lateAnswer = outcome(stood.term.answer(late.pending))
    const lateFailure = later<string>()
    const lateFailing = outcome(stood.term.answer(lateFailure.pending))
    stood.term.standDown()
    late.settle('late')
    lateFailure.fail(new Error('refused'))
    const lapsed = termWorld()
    await lapsed.term.take()
    const slow = later<string>()
    const slowAnswer = outcome(lapsed.term.answer(slow.pending))
    lapsed.fake.down = true
    await lapsed.clock.advance(ACTING_MS)
    slow.settle('slow')

    expect(await Promise.all([keeping, refusing, lateAnswer, lateFailing, slowAnswer])).toEqual([['value', 'kept'], ['error', 'Error: refused'], ['stopped', undefined], ['stopped', undefined], ['stopped', undefined]])
  })

  test('an effect asked for after the term ended never runs', async () => {
    const ran: string[] = []
    const { fake, clock, term } = termWorld()
    const idle = term.act(() => ran.push('idle'))
    await term.take()
    const owning = term.act(() => {
      ran.push('owning')
      return 'done'
    })
    fake.down = true
    await clock.advance(ACTING_MS)
    const lapsed = term.act(() => ran.push('lapsed'))
    const stood = termWorld()
    await stood.term.take()
    stood.term.standDown()
    const after = stood.term.act(() => ran.push('stood down'))

    expect([idle, owning, lapsed, after, ran]).toEqual([undefined, 'done', undefined, undefined, ['owning']])
  })

  test('an outranked term is over at once, raises the term counter to the term heard though never lowers it, and frees the lease', async () => {
    const raised = termWorld()
    await raised.term.take()
    const stopping = raised.term.outranked(5)
    const atOnce = [raised.term.state, raised.term.acting()]
    await stopping
    const higher = termWorld()
    await higher.term.take()
    await higher.other.set('site:term:text', '9')
    await higher.term.outranked(5)

    expect([atOnce, await raised.other.get(KEY), await raised.other.get('site:term:text'), await higher.other.get(KEY), await higher.other.get('site:term:text')]).toEqual([['over', false], null, '5', null, '9'])
  })

  test('an outranked term frees its lease only once the term counter is raised, so whoever takes the text next outranks the term heard', async () => {
    const fake = createFakeRedis()
    const clock = createFakeClock(fake)
    const client = fake.client('a')
    const atFree: (string | null)[] = []
    const redis: Redis = { ...client, eval: async (script, keys, ...args) => {
      script === RAISE || atFree.push(await client.get('site:term:text'))
      return client.eval(script, keys, ...args)
    } }
    const term = createTerm({ redis, clock, names: { lease: KEY, term: 'site:term:text' }, server: 'a', lost: () => {} })
    await term.take()
    await term.outranked(5)

    expect(atFree).toEqual(['5'])
  })

  test('a raise writes the raised term to Redis\'s counter before it is used, so a take that races it gets a term above it', async () => {
    const { fake, clock, term } = termWorld()
    await term.take()
    const raised = await term.raise([7])
    await term.release()
    const racing = createTerm({ redis: fake.client('b'), clock, names: { lease: KEY, term: 'site:term:text' }, server: 'b', lost: () => {} })

    expect([raised, term.term, await racing.take()]).toEqual([8, 8, 9])
  })

  test('a raise whose write to Redis\'s counter fails stops the term and never uses the raised term', async () => {
    const fake = createFakeRedis()
    const clock = createFakeClock(fake)
    const client = fake.client('a')
    const redis: Redis = { ...client, eval: (script, keys, ...args) => script === RAISE ? Promise.reject(new Error('Command timed out')) : client.eval(script, keys, ...args) }
    const term = createTerm({ redis, clock, names: { lease: KEY, term: 'site:term:text' }, server: 'a', lost: () => {} })
    await term.take()

    expect([await outcome(term.raise([7])), term.term, await client.get('site:term:text')]).toEqual([['stopped', undefined], 1, '1'])
  })

  test('a raise whose term ends while its write to Redis\'s counter is out stops and never uses the raised term', async () => {
    const { term } = termWorld()
    await term.take()
    const raising = outcome(term.raise([7]))
    term.standDown()

    expect([await raising, term.term]).toEqual([['stopped', undefined], 1])
  })

  test('a raise that finds the term already above every row\'s writes nothing to Redis', async () => {
    const fake = createFakeRedis()
    const clock = createFakeClock(fake)
    const client = fake.client('a')
    const evals: string[] = []
    const redis: Redis = { ...client, eval: (script, keys, ...args) => {
      evals.push(script)
      return client.eval(script, keys, ...args)
    } }
    const term = createTerm({ redis, clock, names: { lease: KEY, term: 'site:term:text' }, server: 'a', lost: () => {} })
    await redis.set('site:term:text', '7')
    await term.take()

    expect([await term.raise([3, 5]), evals.filter(script => script === RAISE).length]).toEqual([8, 0])
  })

  test('an outranked term answers whether it raised the counter and freed the lease, so the text may be taken again at once', async () => {
    const raised = termWorld()
    await raised.term.take()
    const fake = createFakeRedis()
    const clock = createFakeClock(fake)
    const client = fake.client('a')
    const redis: Redis = { ...client, eval: (script, keys, ...args) => script === RAISE ? Promise.reject(new Error('Command timed out')) : client.eval(script, keys, ...args) }
    const failing = createTerm({ redis, clock, names: { lease: KEY, term: 'site:term:text' }, server: 'a', lost: () => {} })
    await failing.take()

    expect([await raised.term.outranked(5), await failing.outranked(5)]).toEqual([true, false])
  })

  test('a stand-down is final', async () => {
    const stood = termWorld()
    await stood.term.take()
    stood.term.standDown()
    await stood.term.release()
    const retaken = await stood.term.take()
    const leftHeld = await stood.other.get(KEY)
    await stood.clock.advance(LEASE_MS)
    const released = termWorld()
    await released.term.take()
    await released.term.release()
    const retakenAfterRelease = await released.term.take()
    const inFlight = termWorld()
    const taking = inFlight.term.take()
    inFlight.term.standDown()
    const landed = await taking

    expect([
      [retaken, stood.term.state, stood.term.acting(), leftHeld, await stood.other.get(KEY), await stood.other.get('site:term:text')],
      [retakenAfterRelease, released.term.state, released.term.acting(), await released.other.get(KEY), await released.other.get('site:term:text')],
      [landed, inFlight.term.state, inFlight.term.acting(), await inFlight.other.get(KEY)],
    ]).toEqual([[undefined, 'over', false, 'a:1', null, '1'], [undefined, 'over', false, null, '1'], [undefined, 'over', false, null]])
  })

  test('work nobody awaits that runs past a stand-down ends quietly, while any other failure still surfaces', async () => {
    const { term } = termWorld()
    await term.take()
    const unhandled: unknown[] = []
    const heard = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', heard)
    const gate = later<boolean>()
    let ran = 0
    term.quiet(async () => {
      await gate.pending
      ran++
      term.check()
      ran++
    })
    term.standDown()
    term.quiet(() => {
      ran++
      term.check()
    })
    gate.settle(true)
    await new Promise(resolve => setTimeout(resolve, 10))
    process.off('unhandledRejection', heard)

    expect([ran, unhandled]).toEqual([2, []])
    expect(() => term.quiet(() => {
      throw new Error('a bug')
    })).toThrow('a bug')
  })
})
