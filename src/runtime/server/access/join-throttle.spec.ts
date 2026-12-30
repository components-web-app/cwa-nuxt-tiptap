import { describe, expect, test, vi } from 'vitest'
import { Hocuspocus } from '@hocuspocus/server'
import { createJoinThrottle } from './join-throttle'
import { isRefusal, Refused } from './text-of'

function setUp(limit = 3) {
  let time = 0
  const throttle = createJoinThrottle({ limit, windowMs: 60_000, now: () => time })
  const api = vi.fn(async (good: boolean) => {
    if (!good) {
      throw new Refused(401)
    }
    return 'person'
  })
  const join = (address: string, good: boolean, known = false) => throttle.join(address, () => api(good), known).then(() => 'in', () => 'refused')
  return { join, api, later: (ms: number) => time += ms, size: throttle.size }
}

async function times(count: number, act: () => Promise<string>) {
  const results = []
  for (let tries = 0; tries < count; tries++) {
    results.push(await act())
  }
  return results
}

describe('joins from one address', () => {
  test('are refused once it has failed too often, without asking the API', async () => {
    const { join, api } = setUp()
    const failed = await times(3, () => join('198.51.100.7', false))
    api.mockClear()
    const refused = await times(2, () => join('198.51.100.7', true))

    expect([failed, refused, api.mock.calls.length]).toEqual([['refused', 'refused', 'refused'], ['refused', 'refused'], 0])
  })

  test('are let in again as soon as the oldest failure leaves the minute, so nothing is banned', async () => {
    const { join, later } = setUp()
    await join('198.51.100.7', false)
    later(30_000)
    await times(2, () => join('198.51.100.7', false))
    later(30_001)
    const freed = await join('198.51.100.7', true)
    const full = await join('198.51.100.7', false).then(() => join('198.51.100.7', true))

    expect([freed, full]).toEqual(['in', 'refused'])
  })

  test('are not counted when they succeed', async () => {
    const { join } = setUp()
    await times(5, () => join('198.51.100.7', true))
    await times(2, () => join('198.51.100.7', false))

    expect(await join('198.51.100.7', true)).toBe('in')
  })

  test('are not counted while refused, so the address frees up however hard it is tried', async () => {
    const { join, later } = setUp()
    await times(3, () => join('198.51.100.7', false))
    later(59_000)
    await times(10, () => join('198.51.100.7', false))
    later(1_001)

    expect(await join('198.51.100.7', true)).toBe('in')
  })

  test('do not count against another address', async () => {
    const { join } = setUp()
    await times(3, () => join('198.51.100.7', false))

    expect(await join('203.0.113.1', true)).toBe('in')
  })

  test('are forgotten once their minute has passed, however many addresses failed', async () => {
    const { join, later, size } = setUp()
    await Promise.all(Array.from({ length: 50 }, (_, address) => join(`203.0.113.${address}`, false)))
    later(60_001)
    await join('198.51.100.7', false)

    expect(size()).toBe(1)
  })

  test('still let in a cookie already connected while the address is over the limit', async () => {
    const { join } = setUp()
    await times(3, () => join('198.51.100.7', false))

    expect(await join('198.51.100.7', true, true)).toBe('in')
  })

  test.each([
    ['a server error', () => new Refused(503)],
    ['no status', () => new Refused(0)],
    ['no answer at all', () => new Error('down')],
  ])('are not counted when the API could not answer, here with %s, so an outage never turns the address away', async (_, failure) => {
    const throttle = createJoinThrottle({ limit: 300, windowMs: 60_000, now: () => 0 })
    await times(300, () => throttle.join('198.51.100.7', async () => {
      throw failure()
    }, false).then(() => 'in', () => 'failed'))
    const api = vi.fn(async () => 'person')

    expect([await throttle.join('198.51.100.7', api, false), api.mock.calls.length]).toEqual(['person', 1])
  })
})

describe('a refused join', () => {
  async function consoleOf(limit: number, tries: number) {
    const throttle = createJoinThrottle({ limit, windowMs: 60_000 })
    const hocuspocus = new Hocuspocus({ quiet: true, onAuthenticate: () => throttle.join('198.51.100.7', async () => {
      throw new Refused(401)
    }, false) })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const refusals = await times(tries, () => hocuspocus.hooks('onAuthenticate', {} as never).then(() => 'in', () => 'refused'))
    return [refusals, error.mock.calls]
  }

  test('writes nothing to the console from Hocuspocus when it fails', async () => {
    expect(await consoleOf(3, 1)).toEqual([['refused'], []])
  })

  test('writes nothing to the console from Hocuspocus when the address is over the limit', async () => {
    expect(await consoleOf(1, 2)).toEqual([['refused', 'refused'], []])
  })

  test('carries the API\'s answer when it failed, and nothing when the address was over the limit', async () => {
    const { api } = setUp()
    const throttle = createJoinThrottle({ limit: 1, windowMs: 60_000 })
    const causes = await times(2, () => throttle.join('198.51.100.7', () => api(false), false).catch((error: Error) => (error.cause as Refused | undefined)?.status ?? 'none') as Promise<string>)

    expect(causes).toEqual([401, 'none'])
  })

  test('is read as a refusal when the API refused it, and never when the address was over the limit', async () => {
    const { api } = setUp()
    const throttle = createJoinThrottle({ limit: 1, windowMs: 60_000 })
    const errors = await times(2, () => throttle.join('198.51.100.7', () => api(false), false).catch(error => String(isRefusal(error))))

    expect(errors).toEqual(['true', 'false'])
  })
})
