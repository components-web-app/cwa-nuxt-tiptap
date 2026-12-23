import { afterEach, describe, expect, test, vi } from 'vitest'
import { coalesce } from './coalesce'

afterEach(() => vi.useRealTimers())

function reads() {
  const started: string[] = []
  const ends: (() => void)[] = []
  const run = (who: string) => {
    started.push(who)
    return new Promise<void>(resolve => ends.push(resolve))
  }
  return { started, run, end: async () => {
    ends.shift()!()
    await vi.advanceTimersByTimeAsync(0)
  } }
}

describe('re-reads a window asks for', () => {
  test('run as the newest asker who can still ask, so an asker who left since never drops the read', async () => {
    vi.useFakeTimers()
    const { started, run, end } = reads()
    const gone = new Set<string>()
    const refresh = coalesce(run, 1000, who => !gone.has(who))
    void refresh('a')
    void refresh('b')
    void refresh('c')
    gone.add('c')

    await end()
    await vi.advanceTimersByTimeAsync(1000)

    expect(started).toEqual(['a', 'b'])
  })

  test('asked many times while one runs, make only one more, as the last to ask, once it ends', async () => {
    vi.useFakeTimers()
    const { started, run, end } = reads()
    const refresh = coalesce(run, 1000)

    const first = refresh('a')
    const asked = ['b', 'c', 'd'].map(who => refresh(who))
    await vi.advanceTimersByTimeAsync(1000)
    await end()
    await end()

    await Promise.all([first, ...asked])
    expect(started).toEqual(['a', 'd'])
  })

  test('never start less than the gap apart, however fast the first ends', async () => {
    vi.useFakeTimers()
    const { started, run, end } = reads()
    const refresh = coalesce(run, 1000)

    refresh('a')
    await end()
    refresh('b')
    await vi.advanceTimersByTimeAsync(999)
    const early = [...started]
    await vi.advanceTimersByTimeAsync(1)

    expect([early, started]).toEqual([['a'], ['a', 'b']])
  })

  test('asked once after the gap, start at once', async () => {
    vi.useFakeTimers()
    const { started, run, end } = reads()
    const refresh = coalesce(run, 1000)

    refresh('a')
    await end()
    await vi.advanceTimersByTimeAsync(1000)
    refresh('b')

    expect(started).toEqual(['a', 'b'])
  })

  test('a read that fails still lets the next one run', async () => {
    vi.useFakeTimers()
    let calls = 0
    const refresh = coalesce(async () => {
      if (calls++ === 0) {
        throw new Error('down')
      }
    }, 0)

    await expect(refresh('a')).rejects.toThrow('down')
    await refresh('b')

    expect(calls).toBe(2)
  })
})
