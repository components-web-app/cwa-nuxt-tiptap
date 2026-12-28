import { describe, expect, test } from 'vitest'
import { createClaims } from './unsaved'
import { createPeople } from './people'

function claimsOn(local: string[] = []) {
  let now = 0
  const here = local.map(conn => ({ server: 'a', conn }))
  const clock = { now: () => now }
  const people = createPeople({ server: 'a', clock, here: () => here })
  const claims = createClaims({ server: 'a', clock, people })
  return { people, claims, here, later: (ms: number) => (now += ms) }
}

describe('the claims an owner saves as', () => {
  test('the typist is the latest to claim typing, on this server before another', () => {
    const { people, claims, later } = claimsOn(['a1', 'a2'])
    people.here('b', { b1: 'room' })
    claims.typed({ server: 'a', conn: 'a1' })
    later(10)
    claims.typed({ server: 'a', conn: 'a2' })
    later(10)
    claims.typed({ server: 'b', conn: 'b1' })
    const local = claims.typist()
    claims.left('a1')
    claims.left('a2')

    expect([local, claims.typist()]).toEqual([{ server: 'a', conn: 'a2' }, { server: 'b', conn: 'b1' }])
  })

  test('a claim from a connection no longer here is never saved as', () => {
    const { people, claims, here } = claimsOn(['a1'])
    people.here('b', { b1: 'room' })
    claims.typed({ server: 'a', conn: 'a1' })
    claims.typed({ server: 'b', conn: 'b1' })
    here.splice(0)
    people.here('b', {})

    expect(claims.typist()).toBeUndefined()
  })

  test('a save clears only the claims made before its state was taken', () => {
    const { claims, later } = claimsOn(['a1', 'a2'])
    claims.typed({ server: 'a', conn: 'a1' })
    later(10)
    const takenAt = 10
    later(5)
    claims.typed({ server: 'a', conn: 'a2' })
    claims.saved(takenAt)

    expect([claims.claimed('a1'), claims.claimed('a2'), claims.typist()]).toEqual([false, true, { server: 'a', conn: 'a2' }])
  })

  test('a save clears a claim heard at the very moment its state was taken', () => {
    const { claims, later } = claimsOn(['a1'])
    later(10)
    claims.typed({ server: 'a', conn: 'a1' })
    claims.saved(10)

    expect(claims.claimed('a1')).toBe(false)
  })
})
