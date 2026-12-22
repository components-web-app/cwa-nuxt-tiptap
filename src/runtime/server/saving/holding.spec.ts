import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createHolding } from './holding'

interface Text { name: string, connections: number }

function holding() {
  const unloaded: string[] = []
  const hold = createHolding<Text>({ idle: text => !text.connections, unload: text => unloaded.push(text.name) })
  return { unloaded, ...hold }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('holding a text left with typing unsaved', () => {
  test('keeps it for ten minutes, then asks once for it to unload and lets it go', () => {
    const { unloaded, holds } = holding()
    const text = { name: 'a', connections: 0 }

    const held = holds(text)
    vi.advanceTimersByTime(10 * 60_000 - 1)
    const early = [...unloaded]
    vi.advanceTimersByTime(1)

    expect([held, early, unloaded, holds(text)]).toEqual([true, [], ['a'], false])
  })

  test('a text somebody is back in when the ten minutes end is never let go, and is held ten minutes more from when they leave', () => {
    const { unloaded, holds } = holding()
    const text = { name: 'a', connections: 0 }
    holds(text)
    vi.advanceTimersByTime(5 * 60_000)
    text.connections = 1
    vi.advanceTimersByTime(5 * 60_000)
    text.connections = 0

    const held = holds(text)
    vi.advanceTimersByTime(10 * 60_000 - 1)
    const early = [...unloaded]
    vi.advanceTimersByTime(1)

    expect([held, early, unloaded]).toEqual([true, [], ['a']])
  })

  test('a text left again while held starts its ten minutes over', () => {
    const { unloaded, holds } = holding()
    const text = { name: 'a', connections: 0 }
    holds(text)
    vi.advanceTimersByTime(6 * 60_000)

    holds(text)
    vi.advanceTimersByTime(6 * 60_000)
    const early = [...unloaded]
    vi.advanceTimersByTime(4 * 60_000)

    expect([early, unloaded]).toEqual([[], ['a']])
  })

  test('a text that unloads another way is never asked to unload later, and is held anew if it is left again', () => {
    const { unloaded, holds, forget } = holding()
    const text = { name: 'a', connections: 0 }
    holds(text)
    forget(text)
    vi.advanceTimersByTime(10 * 60_000)

    expect([unloaded, holds(text)]).toEqual([[], true])
  })
})
