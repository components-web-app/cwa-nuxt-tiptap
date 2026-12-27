import { afterEach, describe, expect, test, vi } from 'vitest'
import { requestLadder, WAITING_TEXT } from './ladder'

afterEach(() => {
  vi.useRealTimers()
})

describe('the ladder a window shows while its own requests go unanswered', () => {
  test('our own request unanswered for 2 s shows a loader', () => {
    vi.useFakeTimers()
    const ladder = requestLadder()

    ladder.begin('flush')
    vi.advanceTimersByTime(1999)
    const before = ladder.stage.value
    vi.advanceTimersByTime(1)

    expect([before, ladder.stage.value]).toEqual([undefined, 'loading'])
  })

  test('unanswered for 8 s it shows "Waiting for the server…"', () => {
    vi.useFakeTimers()
    const ladder = requestLadder()

    ladder.begin('locked')
    vi.advanceTimersByTime(7999)
    const before = ladder.stage.value
    vi.advanceTimersByTime(1)

    expect([before, ladder.stage.value, WAITING_TEXT]).toEqual(['loading', 'waiting', 'Waiting for the server…'])
  })

  test('an answer clears it, and the oldest request still open sets the stage', () => {
    vi.useFakeTimers()
    const ladder = requestLadder()

    ladder.begin('locked')
    vi.advanceTimersByTime(5000)
    ladder.begin('flush')
    vi.advanceTimersByTime(3000)
    const both = ladder.stage.value
    ladder.end('locked')
    const flushOnly = ladder.stage.value
    ladder.end('flush')
    vi.advanceTimersByTime(10_000)

    expect([both, flushOnly, ladder.stage.value]).toEqual(['waiting', 'loading', undefined])
  })

  test('a request begun again keeps its first start, and clearing ends every one', () => {
    vi.useFakeTimers()
    const ladder = requestLadder()

    ladder.begin('locked')
    vi.advanceTimersByTime(1500)
    ladder.begin('locked')
    vi.advanceTimersByTime(500)
    const again = ladder.stage.value
    ladder.clear()
    vi.advanceTimersByTime(10_000)

    expect([again, ladder.stage.value]).toEqual(['loading', undefined])
  })
})
