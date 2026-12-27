import { describe, expect, test } from 'vitest'
import { createPeople, UNHEARD_RETRY_MS } from './people'

function peopleOn(local: string[] = []) {
  let now = 0
  const here = local.map(conn => ({ server: 'a', conn }))
  const people = createPeople({ server: 'a', clock: { now: () => now }, here: () => here })
  return { people, here, later: (ms: number) => (now += ms) }
}

describe('the people an owner saves as', () => {
  test('the typist is the latest to claim typing, on this server before another', () => {
    const { people, later } = peopleOn(['a1', 'a2'])
    people.here('b', { b1: 'room' })
    people.typed({ server: 'a', conn: 'a1' })
    later(10)
    people.typed({ server: 'a', conn: 'a2' })
    later(10)
    people.typed({ server: 'b', conn: 'b1' })
    const local = people.typist()
    people.left('a1')
    people.left('a2')

    expect([local, people.typist()]).toEqual([{ server: 'a', conn: 'a2' }, { server: 'b', conn: 'b1' }])
  })

  test('a claim from a connection no longer here is never saved as', () => {
    const { people, here } = peopleOn(['a1'])
    people.here('b', { b1: 'room' })
    people.typed({ server: 'a', conn: 'a1' })
    people.typed({ server: 'b', conn: 'b1' })
    here.splice(0)
    people.here('b', {})

    expect(people.typist()).toBeUndefined()
  })

  test('a save clears only the claims made before its state was taken', () => {
    const { people, later } = peopleOn(['a1', 'a2'])
    people.typed({ server: 'a', conn: 'a1' })
    later(10)
    const takenAt = 10
    later(5)
    people.typed({ server: 'a', conn: 'a2' })
    people.saved(takenAt)

    expect([people.claimed('a1'), people.claimed('a2'), people.typist()]).toEqual([false, true, { server: 'a', conn: 'a2' }])
  })

  test('a holder that twice gives no answer is passed over for 30 s, then tried again', () => {
    const { people, later } = peopleOn()
    people.here('b', { b1: 'room', b2: 'room' })
    people.unheard({ server: 'b', conn: 'b1' })
    const once = people.readers()
    people.unheard({ server: 'b', conn: 'b1' })
    const twice = people.readers()
    later(UNHEARD_RETRY_MS)

    expect([once, twice, people.readers()].map(list => list.map(({ conn }) => conn))).toEqual([['b1', 'b2'], ['b2'], ['b1', 'b2']])
  })

  test('hearing from a server again makes its holders usable at once', () => {
    const { people } = peopleOn()
    people.here('b', { b1: 'room' })
    people.here('c', { c1: 'room' })
    ;['b1', 'c1', 'b1', 'c1'].forEach(conn => people.unheard({ server: conn[0]!, conn }))
    people.heardFrom('b')

    expect(people.readers()).toEqual([{ server: 'b', conn: 'b1' }])
  })

  test('requests go through this server\'s connections first, each holder once, and never through one that closed', () => {
    const { people } = peopleOn(['a1', 'a2'])
    people.here('b', { b1: 'room' })
    people.typed({ server: 'b', conn: 'b1' })
    people.here('c', { c1: 'room' })
    people.closed('c1')
    people.closed('a2')

    expect(people.readers()).toEqual([{ server: 'a', conn: 'a1' }, { server: 'b', conn: 'b1' }])
  })

  test('a connection is answering until a request through it is lost, and again once its server is heard from', () => {
    const { people } = peopleOn()
    const bob = { server: 'b', conn: 'b1' }
    const before = people.answering(bob)
    people.unheard(bob)
    const lost = people.answering(bob)
    people.heardFrom('b')

    expect([before, lost, people.answering(bob)]).toEqual([true, false, true])
  })

  test('a closed connection that its server lists again is used again', () => {
    const { people } = peopleOn()
    people.here('c', { c1: 'room' })
    people.closed('c1')
    people.here('c', { c1: 'room' })

    expect(people.readers()).toEqual([{ server: 'c', conn: 'c1' }])
  })

  test('a closed connection this server lists again, as a tab back on the text, is used again, and this server\'s list never counts as another server', () => {
    const { people } = peopleOn(['a1'])
    people.closed('a1')
    const closed = people.readers()
    people.here('a', { a1: 'room' })

    expect([closed, people.readers(), people.present()]).toEqual([[], [{ server: 'a', conn: 'a1' }], ['a']])
  })

  test('the servers present are those holding a connection, and a server whose presence key is gone counts as left', async () => {
    const { people } = peopleOn(['a1'])
    people.here('b', { b1: 'room' })
    people.here('c', {})
    people.here('d', { d1: 'room' })
    const before = people.present()
    await people.stillHere(async at => at !== 'd')

    expect([before, people.present()]).toEqual([['a', 'b', 'd'], ['a', 'b']])
  })
})
