import { describe, expect, test } from 'vitest'
import type { Connection } from '@hocuspocus/server'
import { createRelayWorld, LIVE } from '../../../../test/utils/relay-world'
import type { Relay } from '../relay/relay'
import { createSessions } from './sessions'
import type { Person } from './sessions'
import { createTakeOuts } from './take-outs'

const TEXT = { site: 'example.com', iri: LIVE, field: 'html' }

function world() {
  const sessions = createSessions()
  const closed: string[] = []
  const takenOut: [string, string][] = []
  const relay = (fails = false) => ({
    refuse: (id: string) => {
      if (fails) {
        throw new Error('down')
      }
      takenOut.push(['refused', id])
    },
    unconfirmed: (id: string) => {
      if (fails) {
        throw new Error('down')
      }
      takenOut.push(['unconfirmed', id])
    },
  }) as unknown as Relay
  const seat = (id: string, held: Relay | undefined) => {
    const person = { id, key: 'key', user: 'user', cookie: 'session=a', site: TEXT.site, text: TEXT, iri: LIVE, room: 'room', target: LIVE, ids: new Set<number>(), relay: held } as Person & { relay: Relay }
    sessions.add(person, { messageAddress: 'room', send: () => {}, close: () => void closed.push(id) } as unknown as Connection)
  }
  return { sessions, takeOuts: createTakeOuts(sessions), closed, takenOut, relay, seat }
}

describe('taking a person\'s windows out', () => {
  test.each(['refuse', 'unconfirmed'] as const)('as %s, a window whose relay is missing is owed the take-out, with the others still taken out', async (how) => {
    const { takeOuts, takenOut, relay, seat } = world()
    seat('one', undefined)
    seat('two', relay())

    await expect(takeOuts[how](`key`)).rejects.toThrow()
    expect(takenOut.map(([, id]) => id)).toEqual(['two'])
  })

  test('refused, a window whose take-out throws leaves the others taken out and closed, and the take-out is still owed', async () => {
    const { takeOuts, takenOut, closed, relay, seat } = world()
    seat('one', relay(true))
    seat('two', relay())

    await expect(takeOuts.refuse('key')).rejects.toThrow('down')
    expect([takenOut, closed]).toEqual([[['refused', 'two']], ['two']])
  })

  test('unconfirmed, a window whose take-out throws leaves the others taken out, and the take-out is still owed', async () => {
    const { takeOuts, takenOut, relay, seat } = world()
    seat('one', relay(true))
    seat('two', relay())

    await expect(takeOuts.unconfirmed('key')).rejects.toThrow('down')
    expect(takenOut).toEqual([['unconfirmed', 'two']])
  })

  test('refused while its window is still joining, the window is never held and its typing never watched', async () => {
    const relays = await createRelayWorld()
    const { sessions } = world()
    const takeOuts = createTakeOuts(sessions)
    const held = relays.relay()
    let taken: Promise<void> | undefined
    const alice = await relays.open({
      joining: (window) => {
        sessions.add({ id: window.id, key: 'key', user: 'user', cookie: 'user-1', site: TEXT.site, text: TEXT, iri: LIVE, room: window.room, target: LIVE, ids: new Set([window.doc.clientID]), relay: held }, { messageAddress: window.room, send: () => {}, close: () => {} } as unknown as Connection)
        taken = takeOuts.refuse('key')
      },
    })
    await taken
    alice.type('typed')
    await relays.advance(0)

    expect([held.holds(alice.id), held.claimed(alice.id), relays.of('typed')]).toEqual([false, false, []])
  })
})
