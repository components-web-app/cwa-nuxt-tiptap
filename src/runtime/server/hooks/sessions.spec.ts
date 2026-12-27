import { describe, expect, test } from 'vitest'
import { createSessions } from './sessions'

describe('a fresh editor ID claimed at a join', () => {
  test('is refused to another join while the first is held', () => {
    const sessions = createSessions({ now: () => 0 })

    expect([sessions.claim(7), sessions.claim(7)]).toEqual([true, false])
  })

  test('whose join never comes to be held is free again a minute later, so nothing is kept for it', () => {
    let at = 0
    const sessions = createSessions({ now: () => at })
    sessions.claim(7)
    at = 59_999
    const early = sessions.claim(7)
    at = 60_000

    expect([early, sessions.claim(7)]).toEqual([false, true])
  })
})
