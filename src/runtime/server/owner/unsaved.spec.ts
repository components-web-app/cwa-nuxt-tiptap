import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createClaims, CREDIT_WAIT_MS } from './unsaved'
import { createPeople } from './people'
import { typedBy } from '../../../../test/utils/credits'

function claimsOn(local: string[] = []) {
  let now = 0
  const here = local.map(conn => ({ server: 'a', conn }))
  const clock = { now: () => now, after: () => () => {} }
  const people = createPeople({ server: 'a', clock, here: () => here })
  const claims = createClaims({ server: 'a', clock, people })
  return { people, claims, here, later: (ms: number) => (now += ms) }
}

describe('the claims an owner saves as', () => {
  test('the typist is the latest to claim typing, on this server before another', () => {
    const { people, claims, later } = claimsOn(['a1', 'a2'])
    people.here('b', { b1: 'room' })
    claims.typed(typedBy('a', 'a1'))
    later(10)
    claims.typed(typedBy('a', 'a2'))
    later(10)
    claims.typed(typedBy('b', 'b1'))
    const local = claims.typist()
    claims.left('a1')
    claims.left('a2')

    expect([local, claims.typist()]).toEqual([{ server: 'a', conn: 'a2' }, { server: 'b', conn: 'b1' }])
  })

  test('a claim from a connection no longer here is never saved as', () => {
    const { people, claims, here } = claimsOn(['a1'])
    people.here('b', { b1: 'room' })
    claims.typed(typedBy('a', 'a1'))
    claims.typed(typedBy('b', 'b1'))
    here.splice(0)
    people.here('b', {})

    expect(claims.typist()).toBeUndefined()
  })

  test('a save clears only the claims made before its state was taken', () => {
    const { claims, later } = claimsOn(['a1', 'a2'])
    claims.typed(typedBy('a', 'a1'))
    later(10)
    const takenAt = 10
    later(5)
    claims.typed(typedBy('a', 'a2'))
    claims.saved(takenAt, Y.emptySnapshot)

    expect([claims.claimed('a1'), claims.claimed('a2'), claims.typist()]).toEqual([false, true, { server: 'a', conn: 'a2' }])
  })

  test('a save clears a claim heard at the very moment its state was taken', () => {
    const { claims, later } = claimsOn(['a1'])
    later(10)
    claims.typed(typedBy('a', 'a1'))
    claims.saved(10, Y.emptySnapshot)

    expect(claims.claimed('a1')).toBe(false)
  })
})

const SAVED = 9

function deletes(...ranges: [number, number][]) {
  const set = Y.createDeleteSet()
  ranges.length && set.clients.set(SAVED, ranges.map(([clock, len]) => ({ clock, len })) as never)
  return set
}

const userOf = (conn: string) => `/_api/users/${conn}`
const base = Y.createSnapshot(deletes(), new Map([[SAVED, 20]]))
const without = (...ranges: [number, number][]) => Y.createSnapshot(deletes(...ranges), new Map([[SAVED, 20]]))

function creditsOn() {
  let now = 0
  let timers: { at: number, run: () => void }[] = []
  const clock = {
    now: () => now,
    after(ms: number, run: () => void) {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => void (timers = timers.filter(one => one !== timer))
    },
  }
  const people = createPeople({ server: 'a', clock, here: () => [{ server: 'a', conn: 'a1' }, { server: 'a', conn: 'a2' }] })
  const logs: [string, Record<string, unknown> | undefined][] = []
  const claims = createClaims({ server: 'a', clock, people, log: (event, fields) => logs.push([event, fields]) })
  const advance = async (ms: number) => {
    const end = now + ms
    for (let next = timers.sort((one, other) => one.at - other.at)[0]; next && next.at <= end; next = timers.sort((one, other) => one.at - other.at)[0]) {
      timers = timers.filter(timer => timer !== next)
      now = next.at
      next.run()
      await Promise.resolve()
    }
    now = end
    await Promise.resolve()
  }
  const deleted = (conn: string, seq: number, ...ranges: [number, number][]) => claims.typed(typedBy('a', conn, { user: userOf(conn), seq, sv: new Map(), ds: deletes(...ranges) }))
  const inserted = (conn: string, seq: number, client: number, clock: number) => claims.typed(typedBy('a', conn, { user: userOf(conn), seq, sv: new Map([[client, clock]]) }))
  return { claims, logs, advance, deleted, inserted, now: () => now }
}

describe('the credits an owner names a save\'s people from', () => {
  test('the newest credit for a connection is kept by its count, and an older one heard after it is ignored', async () => {
    const { claims, deleted } = creditsOn()
    deleted('a1', 2, [0, 3])
    deleted('a1', 1, [5, 2])

    expect(await claims.contributors(base, without([0, 3]), false)).toEqual([userOf('a1')])
    expect(await claims.contributors(base, without([5, 2]), false)).toEqual([])
  })

  test('a landed save clears each credit it holds, and keeps any it doesn\'t hold yet', async () => {
    const { claims, logs, deleted } = creditsOn()
    deleted('a1', 1, [0, 3])
    deleted('a2', 1, [5, 2])
    claims.saved(0, without([0, 3]))

    expect(await claims.contributors(base, without([0, 3], [5, 2]), false)).toEqual([userOf('a2')])
    expect(logs).toEqual([['unattributed', { unexplained: 3, named: 1 }]])
  })

  test('an editor ID names its person for the room\'s life, after the save that held their credit', async () => {
    const { claims, inserted } = creditsOn()
    inserted('a1', 1, 40, 3)
    claims.saved(0, Y.createSnapshot(deletes(), new Map([[SAVED, 20], [40, 3]])))

    expect(await claims.contributors(base, Y.createSnapshot(deletes(), new Map([[SAVED, 20], [40, 5]])), false)).toEqual([userOf('a1')])
  })

  test('a leaver\'s credit stays until a save holding their words lands', async () => {
    const { claims, deleted } = creditsOn()
    deleted('a1', 1, [0, 3])
    claims.left('a1')
    claims.closed('a1')
    claims.saved(0, without([5, 2]))
    const kept = await claims.contributors(base, without([0, 3]), false)
    claims.saved(0, without([0, 3]))

    expect([kept, await claims.contributors(base, without([0, 3]), false)]).toEqual([[userOf('a1')], []])
  })

  test('a background save waits for a credit not yet heard and goes as soon as it arrives', async () => {
    const { claims, logs, deleted, advance, now } = creditsOn()
    const named = claims.contributors(base, without([0, 3]), true)
    await advance(100)
    deleted('a1', 1, [0, 3])
    const users = await named

    expect([users, now(), logs]).toEqual([[userOf('a1')], 100, []])
  })

  test('a background save waits at most 500 ms, then goes with whom it has and logs `unattributed` once, as counts', async () => {
    const { claims, logs, deleted, advance } = creditsOn()
    deleted('a2', 1, [10, 1])
    let users: string[] | undefined
    void claims.contributors(base, without([0, 3], [10, 1]), true).then(named => users = named)
    await advance(CREDIT_WAIT_MS - 1)
    const early = users
    await advance(1)

    expect([early, users, logs]).toEqual([undefined, [userOf('a2')], [['unattributed', { unexplained: 3, named: 1 }]]])
  })

  test('any other save goes at once with whom it has', async () => {
    const { claims, logs } = creditsOn()

    expect([await claims.contributors(base, without([0, 3]), false), logs.length]).toEqual([[], 1])
  })

  test('a refusal takes the person off their credit, so their deletes and editor IDs name nobody, and anything they send after is ignored', async () => {
    const { claims, logs, deleted } = creditsOn()
    deleted('a1', 1, [0, 3])
    claims.disown('a1', [40])
    deleted('a1', 2, [5, 2])

    expect([await claims.contributors(base, without([0, 3]), false), await claims.contributors(base, Y.createSnapshot(deletes(), new Map([[SAVED, 20], [40, 2]])), false), claims.claimed('a1'), logs]).toEqual([[], [], false, []])
  })

  test('the server\'s own change names nobody, and one made for a person names them', async () => {
    const { claims, logs } = creditsOn()
    claims.own({ clients: [40], ds: deletes([0, 3]) })
    claims.own({ clients: [41], ds: deletes() }, userOf('a1'))
    claims.own({ clients: [], ds: deletes([5, 2]) }, userOf('a2'))

    expect([await claims.contributors(base, Y.createSnapshot(deletes([0, 3]), new Map([[SAVED, 20], [40, 1]])), false), await claims.contributors(base, Y.createSnapshot(deletes(), new Map([[SAVED, 20], [41, 1]])), false), await claims.contributors(base, without([5, 2]), false), logs]).toEqual([[], [userOf('a1')], [userOf('a2')], []])
  })

  test('more than 50 people are cut to the first 50 in sorted order, and their count is logged', async () => {
    const { claims, logs, inserted } = creditsOn()
    const conns = Array.from({ length: 51 }, (_, at) => `c${String(at).padStart(2, '0')}`)
    conns.forEach((conn, at) => inserted(conn, 1, 100 + at, 1))
    const now = Y.createSnapshot(deletes(), new Map([[SAVED, 20], ...conns.map((_, at): [number, number] => [100 + at, 1])]))

    expect([await claims.contributors(base, now, false), logs]).toEqual([conns.slice(0, 50).map(userOf), [['contributors-capped', { count: 51 }]]])
  })

  test('a newer credit that names nothing changed ends the connection\'s claim, so the next save goes with another\'s cookie', async () => {
    const { claims, inserted, advance } = creditsOn()
    inserted('a1', 1, 100, 1)
    await advance(10)
    inserted('a2', 1, 200, 1)
    claims.typed(typedBy('a', 'a2', { user: userOf('a2'), seq: 2, sv: new Map() }))

    expect([claims.claimed('a2'), claims.typist()]).toEqual([false, { server: 'a', conn: 'a1' }])
  })

  test('an older credit that names nothing, heard after a newer one, leaves the claim', () => {
    const { claims, inserted } = creditsOn()
    inserted('a1', 2, 100, 1)
    claims.typed(typedBy('a', 'a1', { user: userOf('a1'), seq: 1, sv: new Map() }))

    expect(claims.claimed('a1')).toBe(true)
  })

  test('an older credit that names something, heard after a newer one that names nothing, leaves no claim', () => {
    const { claims, inserted } = creditsOn()
    claims.typed(typedBy('a', 'a1', { user: userOf('a1'), seq: 2, sv: new Map() }))
    inserted('a1', 1, 100, 1)

    expect([claims.claimed('a1'), claims.typist()]).toEqual([false, undefined])
  })

  test('a credit that names nothing changed is no claim of typing', () => {
    const { claims } = creditsOn()
    claims.typed(typedBy('a', 'a1', { sv: new Map(), erased: deletes([0, 3]) }))

    expect([claims.claimed('a1'), claims.typist()]).toEqual([false, undefined])
  })

  test('a credit stays until a landed save holds what its connection erased as well', () => {
    const { claims } = creditsOn()
    claims.typed(typedBy('a', 'a2', { erased: deletes([3, 1]) }))
    claims.saved(0, Y.createSnapshot(deletes(), new Map([[SAVED, 20], [100, 1]])))
    const kept = claims.erasedBesides('a1').clients.size
    claims.saved(0, Y.createSnapshot(deletes([3, 1]), new Map([[SAVED, 20], [100, 1]])))

    expect([kept, claims.erasedBesides('a1').clients.size]).toEqual([1, 0])
  })

  test('what others erased leaves out the connection asked about and anyone refused', () => {
    const { claims } = creditsOn()
    claims.typed(typedBy('a', 'a1', { erased: deletes([0, 1]) }))
    claims.typed(typedBy('a', 'a2', { ds: deletes([2, 1]), erased: deletes([3, 1]) }))
    claims.typed(typedBy('a', 'a3', { erased: deletes([4, 1]) }))
    claims.disown('a3', [])

    expect([...Y.mergeDeleteSets([claims.erasedBesides('a1')]).clients.get(SAVED)!].map(({ clock, len }) => [clock, len])).toEqual([[2, 2]])
  })
})
